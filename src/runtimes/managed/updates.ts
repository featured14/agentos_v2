import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Detection, RuntimeId } from "../../shared/runtimes";
import { runtimeId } from "../../shared/runtimes";
import type {
  RuntimeInstall,
  RuntimeInstalls,
  RuntimeUpdateAction,
} from "../../shared/runtime-updates";
import { releaseUrl, type Fetch } from "./catalog";
import { installRuntime, runtimeVerification } from "./install";
import { runtimeManifests, type RuntimeBinaryManifest } from "./manifest";
import { RuntimeProbeTimeout } from "./probe";
import { runtimeStore, type StoreState } from "./store";
import {
  receiptSchema,
  receiptFiles,
  tool,
  verifyReceipt,
  verifyTree,
  type Receipt,
} from "./verify";

const checkInterval = 6 * 60 * 60_000;

function older(version: string, minimum: string) {
  const actual = version.split(".").map(Number);
  return minimum
    .split(".")
    .map(Number)
    .some(
      (value, index, parts) =>
        (actual[index] ?? 0) < value &&
        parts.slice(0, index).every((part, i) => part === actual[i]),
    );
}

export function managedRuntimes(
  data: string,
  fetch: Fetch,
  {
    manifests = runtimeManifests(fetch, join(data, "runtimes", "catalog")),
    verification = runtimeVerification,
    retryDelaysMs = [30_000, 120_000, 600_000],
    retained = (): string[] => [],
    startupKeep = (): string[] => [],
    canRetire = async () => true,
  }: {
    manifests?: Record<RuntimeId, RuntimeBinaryManifest>;
    verification?: typeof runtimeVerification;
    retryDelaysMs?: number[];
    retained?: (id: RuntimeId) => string[];
    startupKeep?: (id: RuntimeId) => string[];
    canRetire?: (id: RuntimeId, version: string) => Promise<boolean>;
  } = {},
) {
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  let downloads: Promise<unknown> = Promise.resolve();
  let interval: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  const architecture =
    process.platform === "darwin" && process.arch === "x64"
      ? tool("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"], {
          env: {},
          timeout: 3000,
        }).then(
          ({ stdout }) => (stdout.trim() === "1" ? "arm64" : process.arch),
          () => process.arch,
        )
      : Promise.resolve(process.arch);

  function runtime(id: RuntimeId) {
    const manifest = manifests[id];
    let state: StoreState = { channel: "stable" };
    const status: RuntimeInstall = {
      runtime: id,
      channel: "stable",
      phase: "missing",
      diskBytes: 0,
      activeTurns: 0,
    };
    const receipts = new Map<string, Receipt>();
    let operation: Promise<void> | undefined;
    let prepared = false;
    let published = false;
    let repairVersion: string | undefined;
    let retry: NodeJS.Timeout | undefined;
    let retryIndex = 0;
    let timedOut = false;
    let lastProgress = 0;
    const targetPromise = architecture.then(
      (arch) =>
        Object.entries(manifest.targets).find(
          ([, target]) =>
            target.os === process.platform && target.arch === arch,
        )?.[0],
    );
    const storePromise = targetPromise.then((target) =>
      target ? runtimeStore(data, id, target) : undefined,
    );

    async function verify(version: string, probe: boolean, fast = false) {
      const store = (await storePromise)!;
      const root = store.versionPath(version);
      if (!(await lstat(root)).isDirectory())
        throw new Error("Runtime version directory is unavailable.");
      const path = join(root, "install.json");
      const file = await lstat(path);
      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        (file.mode & 0o777) !== 0o444 ||
        file.size > 256 * 1024
      )
        throw new Error("Runtime receipt is invalid.");
      const receipt = receiptSchema.parse(
        JSON.parse(await readFile(path, "utf8")),
      );
      const target = (await targetPromise)!;
      if (
        receipt.version !== version ||
        receipt.target !== target ||
        receipt.teamId !== manifest.verify.appleTeamId ||
        older(version, manifest.versionRange.min)
      )
        throw new Error(
          "Runtime receipt does not match the requested install.",
        );
      releaseUrl(receipt.source, manifest.source.allowedHosts);
      if (fast) {
        await verifyReceipt(root, manifest, receipt, verification.checkTeam);
        receipts.set(version, receipt);
        return receipt;
      }
      const { files, signed } = await verifyTree(
        root,
        manifest,
        version,
        target,
        verification.checkTeam,
      );
      if (
        JSON.stringify(files) !==
        JSON.stringify(
          receipt.files.map(({ path, sha256, size }) => ({
            path,
            sha256,
            size,
          })),
        )
      )
        throw new Error("Runtime files differ from the verified receipt.");
      for (const entry of files) {
        if (
          ((await lstat(join(root, entry.path))).mode & 0o777) !==
          (signed.has(entry.path) ? 0o555 : 0o444)
        ) {
          throw new Error(
            "Runtime file permissions differ from the verified install.",
          );
        }
      }
      if (probe) {
        try {
          await verification.probe(root, manifest, version);
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) timedOut = true;
          throw error;
        }
      }
      const refreshed = {
        ...receipt,
        files: await receiptFiles(root, files, signed),
      };
      const temp = join(root, "..", "..", `receipt-${randomUUID()}.tmp`);
      try {
        await writeFile(temp, JSON.stringify(refreshed), {
          mode: 0o444,
          flag: "wx",
        });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
      receipts.set(version, refreshed);
      return refreshed;
    }

    async function publish(next: StoreState) {
      const store = (await storePromise)!;
      await store.write(next);
      state = next;
      const current = next.current && receipts.get(next.current);
      status.current = current
        ? {
            version: current.version,
            path: join(store.versionPath(current.version), manifest.entrypoint),
            target: current.target,
            verifiedAt: current.verifiedAt,
            quarantined: current.quarantined,
            source: current.source,
          }
        : undefined;
      status.previous =
        next.previous && receipts.has(next.previous)
          ? { version: next.previous }
          : undefined;
      status.phase = current
        ? "ready"
        : next.repairVersion
          ? "repairing"
          : "missing";
      status.rolledBack = !!(
        current &&
        ((next.repairVersion && older(current.version, next.repairVersion)) ||
          (status.previous && older(current.version, status.previous.version)))
      );
      status.newerThanTested = current
        ? older(manifest.versionRange.testedUpTo, current.version)
        : undefined;
      status.diskBytes = [...receipts.values()].reduce(
        (total, receipt) =>
          total + receipt.files.reduce((sum, file) => sum + file.size, 0),
        0,
      );
      published = true;
      changed();
    }

    async function stage(version: string) {
      if (older(version, manifest.versionRange.min))
        throw new Error(
          "Published runtime version is below AgentOS’s minimum.",
        );
      if (receipts.has(version)) return;
      const store = (await storePromise)!;
      const target = (await targetPromise)!;
      const work = downloads.then(async () => {
        if (closed) return;
        const release = await manifest.source.release(version, target);
        const receipt = await installRuntime(
          fetch,
          manifest,
          release,
          version,
          target,
          store.stagePath(),
          store.versionPath(version),
          (phase, progress) => {
            const now = performance.now();
            if (
              progress !== undefined &&
              progress > 0 &&
              progress < 1 &&
              now - lastProgress < 200
            )
              return;
            lastProgress = now;
            status.update = { version, phase, progress };
            changed();
          },
          verification,
        );
        receipts.set(version, receipt);
      });
      downloads = work.catch(() => undefined);
      await work;
    }

    async function invalidate(version: string) {
      receipts.delete(version);
      // A pinned path must survive a host restart until its turn releases it.
      if (retained(id).includes(version) || !(await canRetire(id, version)))
        return false;
      await (await storePromise)!.moveBroken(version);
      return true;
    }

    async function recover(version: string) {
      prepared = true;
      repairVersion = version;
      receipts.delete(version);
      status.phase = "repairing";
      status.current = undefined;
      published = true;
      changed();
      let previous = state.previous;
      if (previous === version) previous = undefined;
      state = {
        ...state,
        current: undefined,
        previous: undefined,
        repairVersion: version,
      };
      if (previous) {
        try {
          await verify(previous, true);
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) {
            timedOut = true;
            state.previous = previous;
          } else await invalidate(previous);
          previous = undefined;
        }
      }
      await publish({ ...state, current: previous });
      status.rolledBack = !!previous;
      status.error = "The current version is being repaired.";
      changed();
      await invalidate(version);
    }

    async function prepare() {
      const store = await storePromise;
      if (!store)
        throw new Error("AgentOS has no managed runtime for this platform.");
      await store.prepare();
      state = await store.read();
      repairVersion = state.repairVersion;
      status.setupRequired = !state.current && !state.previous;
      status.lastCheckedAt = state.lastCheckedAt;
      status.latestVersion = state.availableVersion;
      const current = state.current;
      if (current) {
        try {
          try {
            await verify(current, false, true);
          } catch {
            await verify(current, false);
          }
        } catch {
          await recover(current);
        }
      } else if (state.previous) {
        await verify(state.previous, true);
        state = { ...state, current: state.previous, previous: undefined };
      }
      prepared = true;
      await publish(state);
      // Previous/staged versions stay on disk but do not delay current publication.
      await store.sweep(
        new Set([
          ...[
            state.current,
            state.previous,
            state.availableVersion,
            state.repairVersion,
          ].filter((v): v is string => !!v),
          ...retained(id),
          ...startupKeep(id),
        ]),
      );
    }

    async function maintain() {
      if (!state.current && state.previous) {
        const previous = state.previous;
        try {
          await verify(previous, true);
          await publish({ ...state, current: previous, previous: undefined });
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) {
            timedOut = true;
            throw error;
          }
          await invalidate(previous);
          state = { ...state, previous: undefined };
        }
      }
      const current = state.current;
      if (current) {
        try {
          await verify(current, true);
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) {
            timedOut = true;
            throw error;
          }
          await recover(current);
        }
      }
      if (closed) return;
      if (repairVersion) {
        const version = repairVersion;
        if (!(await invalidate(version))) {
          status.error =
            "Runtime repair is waiting for its active turns to finish.";
          changed();
          return;
        }
        try {
          await stage(version);
          const previous = state.current;
          repairVersion = undefined;
          status.error = undefined;
          status.update = undefined;
          await publish({
            ...state,
            current: version,
            previous,
            repairVersion: undefined,
          });
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) timedOut = true;
          status.error =
            "The current version could not be repaired. Retry the check.";
          status.update = {
            version,
            phase: timedOut ? "retry" : "failed",
            error: status.error,
          };
          changed();
          if (!state.current) throw error;
        }
      }
      if (state.previous && !receipts.has(state.previous)) {
        try {
          await verify(state.previous, true);
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) timedOut = true;
          else {
            await invalidate(state.previous);
            state = { ...state, previous: undefined };
          }
        }
        await publish(state);
      }
      const staged = state.availableVersion;
      if (
        staged &&
        staged !== state.current &&
        staged !== state.previous &&
        !receipts.has(staged)
      ) {
        try {
          await verify(staged, true);
          status.update = { version: staged, phase: "ready" };
          changed();
        } catch (error) {
          if (error instanceof RuntimeProbeTimeout) {
            timedOut = true;
            throw error;
          }
          await invalidate(staged);
        }
      }
    }

    async function check() {
      if (!prepared) await prepare();
      if (closed) return;
      await maintain();
      if (closed || repairVersion) return;
      if (!state.current) {
        status.phase = "installing";
        changed();
      }
      let version: string;
      try {
        version = await manifest.source.latest("stable");
        const lastCheckedAt = new Date().toISOString();
        await (await storePromise)!.write({
          ...state,
          lastCheckedAt,
          availableVersion: version,
        });
        state = { ...state, lastCheckedAt, availableVersion: version };
        status.lastCheckedAt = lastCheckedAt;
        status.latestVersion = version;
        status.checkError = undefined;
      } catch {
        status.checkError = "Could not reach the stable release catalog.";
        if (!state.current) throw new Error(status.checkError);
        changed();
        return;
      }
      if (
        version === state.current ||
        (state.current && older(version, state.current))
      ) {
        status.update = undefined;
        changed();
        return;
      }
      try {
        await stage(version);
        if (closed) return;
        status.error = undefined;
        if (!state.current) {
          status.update = undefined;
          await publish({ ...state, current: version });
        } else {
          status.update = { version, phase: "ready" };
          await publish(state);
        }
      } catch (error) {
        if (error instanceof RuntimeProbeTimeout) timedOut = true;
        status.update = {
          version,
          phase: error instanceof RuntimeProbeTimeout ? "retry" : "failed",
          error:
            error instanceof Error
              ? error.message
              : "Runtime verification failed.",
        };
        if (!state.current) status.phase = "error";
        changed();
      }
    }

    async function switchVersion(type: "apply-update" | "rollback") {
      const version =
        type === "rollback"
          ? status.previous?.version
          : status.update?.phase === "ready"
            ? status.update.version
            : undefined;
      if (!version) return;
      status.waiting = { version };
      changed();
      try {
        await verify(version, false);
        const current = state.current;
        await publish({ ...state, current: version, previous: current });
        status.error = undefined;
        status.update =
          type === "rollback" && current
            ? { version: current, phase: "ready" }
            : undefined;
      } finally {
        status.waiting = undefined;
        changed();
      }
    }

    function run(action: RuntimeUpdateAction["type"]) {
      if (closed || operation) return operation;
      clearTimeout(retry);
      retry = undefined;
      timedOut = false;
      status.checking = action === "check-updates" || action === "install";
      if (status.checking) status.error = undefined;
      changed();
      const work = Promise.resolve().then(() =>
        action === "apply-update" || action === "rollback"
          ? switchVersion(action)
          : check(),
      );
      operation = work
        .catch((error: unknown) => {
          if (error instanceof RuntimeProbeTimeout) timedOut = true;
          status.error =
            error instanceof Error
              ? error.message
              : "Runtime operation failed.";
          if (!status.current) status.phase = "error";
          changed();
        })
        .finally(() => {
          operation = undefined;
          status.checking = false;
          changed();
          if (timedOut && retryIndex < retryDelaysMs.length && !closed) {
            retry = setTimeout(() => {
              void run("check-updates");
            }, retryDelaysMs[retryIndex++]).unref();
          } else if (!timedOut) retryIndex = 0;
        });
      return operation;
    }

    function detect(): Detection {
      if (!status.current) return null;
      const { path, version, target, verifiedAt } = status.current;
      return { path, version, source: "managed", target, verifiedAt };
    }

    return {
      status,
      initialized: () => published || status.phase === "error",
      stop: () => clearTimeout(retry),
      settled: () => operation,
      retentionChanged() {
        if (repairVersion && !retained(id).includes(repairVersion)) {
          void (operation ?? Promise.resolve()).then(() =>
            run("check-updates"),
          );
        }
      },
      detect,
      run,
      resolve() {
        const detection = detect();
        if (!detection) return;
        status.activeTurns++;
        let released = false;
        return {
          ...detection,
          release() {
            if (released) return;
            released = true;
            status.activeTurns--;
          },
        };
      },
    };
  }

  const entries = { claude: runtime("claude"), codex: runtime("codex") };
  function action(request: RuntimeUpdateAction) {
    for (const id of request.runtime ? [request.runtime] : runtimeId.options)
      void entries[id].run(request.type);
  }
  return {
    status: (): RuntimeInstalls => ({
      claude: structuredClone(entries.claude.status),
      codex: structuredClone(entries.codex.status),
    }),
    detect: async (id: RuntimeId) => entries[id].detect(),
    resolve: (id: RuntimeId) => entries[id].resolve(),
    action,
    initialized: (id: RuntimeId) => entries[id].initialized(),
    retentionChanged: () => {
      for (const entry of Object.values(entries)) entry.retentionChanged();
    },
    onChanged(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (interval || closed) return;
      action({ type: "check-updates" });
      interval = setInterval(
        () => action({ type: "check-updates" }),
        checkInterval,
      ).unref();
    },
    stop() {
      closed = true;
      clearInterval(interval);
      for (const entry of Object.values(entries)) entry.stop();
      return Promise.all(
        Object.values(entries).map((entry) => entry.settled()),
      ).then(() => undefined);
    },
  };
}

export type ManagedRuntimes = ReturnType<typeof managedRuntimes>;
