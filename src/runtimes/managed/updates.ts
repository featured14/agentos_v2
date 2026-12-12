import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Detection, RuntimeId } from "../../shared/runtimes";
import { runtimeId } from "../../shared/runtimes";
import type {
  RuntimeInstall,
  RuntimeInstalls,
  RuntimeUpdateAction,
} from "../../shared/runtime-updates";
import type { Fetch } from "./catalog";
import { installRuntime, runtimeVerification } from "./install";
import { runtimeManifests } from "./manifest";
import { runtimeStore, type StoreState } from "./store";
import { receiptSchema, tool, verifyTree, type Receipt } from "./verify";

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

    async function verify(version: string, probe: boolean) {
      const store = (await storePromise)!;
      const root = store.versionPath(version);
      if (!(await lstat(root)).isDirectory())
        throw new Error("Runtime version directory is unavailable.");
      const path = join(root, "install.json");
      const file = await lstat(path);
      if (!file.isFile() || file.size > 128 * 1024)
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
      const { files, signed } = await verifyTree(
        root,
        manifest,
        version,
        target,
        verification.checkTeam,
      );
      if (JSON.stringify(files) !== JSON.stringify(receipt.files))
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
      if (probe) await verification.probe(root, manifest, version);
      receipts.set(version, receipt);
      return receipt;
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
          }
        : undefined;
      status.previous =
        next.previous && receipts.has(next.previous)
          ? { version: next.previous }
          : undefined;
      status.phase = current ? "ready" : "missing";
      status.rolledBack = !!(
        current &&
        status.previous &&
        older(current.version, status.previous.version)
      );
      status.newerThanTested = current
        ? older(manifest.versionRange.testedUpTo, current.version)
        : undefined;
      status.diskBytes = [...receipts.values()].reduce(
        (total, receipt) =>
          total + receipt.files.reduce((sum, file) => sum + file.size, 0),
        0,
      );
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

    async function prepare(cold: boolean) {
      const store = await storePromise;
      if (!store)
        throw new Error("AgentOS has no managed runtime for this platform.");
      if (cold) {
        await store.prepare();
        state = await store.read();
        status.setupRequired = !state.current && !state.previous;
        status.lastCheckedAt = state.lastCheckedAt;
      } else {
        status.phase = "repairing";
        status.error = undefined;
        changed();
      }
      if (state.previous) {
        try {
          await verify(state.previous, true);
        } catch {
          receipts.delete(state.previous);
          await store.moveBroken(state.previous);
          state.previous = undefined;
        }
      }
      if (state.current) {
        try {
          await verify(state.current, true);
        } catch {
          status.phase = "repairing";
          status.current = undefined;
          changed();
          receipts.delete(state.current);
          await store.moveBroken(state.current);
          try {
            await stage(state.current);
          } catch {
            status.error = "The current version could not be repaired.";
            state.current = state.previous;
            state.previous = undefined;
          }
        }
      }
      if (state.availableVersion && !receipts.has(state.availableVersion)) {
        try {
          await verify(state.availableVersion, true);
        } catch {
          await store.moveBroken(state.availableVersion);
        }
      }
      if (cold) await store.sweep(new Set(receipts.keys()));
      status.update =
        state.availableVersion &&
        state.availableVersion !== state.current &&
        receipts.has(state.availableVersion)
          ? { version: state.availableVersion, phase: "ready" }
          : undefined;
      await publish(state);
      prepared = true;
    }

    async function check(repair: boolean) {
      if (!prepared) await prepare(true);
      else if (repair && !status.activeTurns) await prepare(false);
      if (closed) return;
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
        status.update = {
          version,
          phase: "failed",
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
      if (!version || !receipts.has(version)) return;
      if (status.activeTurns) {
        status.waiting = type;
        changed();
        return;
      }
      // Block new leases during the asynchronous state transition.
      status.waiting = type;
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
      if (closed || operation || (status.waiting && action !== status.waiting))
        return operation;
      status.checking =
        action === "check-updates" ||
        action === "install" ||
        action === "repair";
      changed();
      const work = Promise.resolve().then(() =>
        action === "apply-update" || action === "rollback"
          ? switchVersion(action)
          : check(action === "repair"),
      );
      operation = work
        .catch((error: unknown) => {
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
      detect,
      run,
      resolve() {
        const detection = detect();
        if (!detection || status.waiting || status.phase === "repairing")
          return;
        status.activeTurns++;
        changed();
        let released = false;
        return {
          ...detection,
          release() {
            if (released) return;
            released = true;
            status.activeTurns--;
            const waiting = status.waiting;
            if (!status.activeTurns && waiting)
              void Promise.resolve(operation).then(() => run(waiting));
            changed();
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
    onChanged(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      action({ type: "check-updates" });
      interval = setInterval(
        () => action({ type: "check-updates" }),
        checkInterval,
      ).unref();
    },
    stop() {
      closed = true;
      clearInterval(interval);
    },
  };
}

export type ManagedRuntimes = ReturnType<typeof managedRuntimes>;
