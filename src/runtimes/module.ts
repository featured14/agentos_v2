import type { Detection } from "../shared/runtimes";
import { randomUUID } from "node:crypto";
import type { Manifest } from "../core/modules";
import { cheapTitleSettings } from "../core/runtime-adapter-manifest";
import { runtimeCheck } from "../main/runtime-checks";
import {
  accepts,
  connectedAccounts,
  runtimes,
  type Account,
  type RuntimeAction,
  type RuntimeId,
  type RuntimeState,
  type Selection,
} from "../shared/runtimes";
import type { loadStorage } from "../storage/module";
import { CredentialEncryptionUnavailable } from "./credentials";
import type { Checked, RuntimeProvider } from "./provider";

export const runtimeManifest: Manifest = {
  id: "runtimes",
  version: "0.1.0",
  dependencies: ["storage"],
  requires: ["runtime.storage"],
  provides: ["runtime.accounts"],
};
type Repository = ReturnType<typeof loadStorage>["runtimes"];
type Binding = Selection & { runtime: RuntimeId; accountId: string };

export function loadRuntimes(
  repo: Repository,
  provider: RuntimeProvider,
  revokeUsage?: (accountId: string) => Promise<void>,
  quiesceUsage?: (accountId: string) => Promise<void>,
) {
  const detection: RuntimeState["detection"] = { claude: null, codex: null };
  let login: RuntimeState["login"] = null;
  let controller: AbortController | undefined;
  let submitCode: (() => Promise<void>) | undefined;
  let operation: Promise<unknown> | undefined;
  let checking: string[] = [];
  let activation = false;
  let closed = false;

  async function detect(id: RuntimeId) {
    detection[id] = await provider.detect(id).catch(() => null);
    return detection[id];
  }
  async function state(): Promise<RuntimeState> {
    return {
      ...(await repo.list()),
      detection: { ...detection },
      login,
      checking,
    };
  }
  function save(account: Account) {
    return repo.write({ type: "runtime.save", account });
  }
  const eligible = (state: RuntimeState, choice: Binding) =>
    connectedAccounts(state).some(
      (a) =>
        a.id === choice.accountId &&
        a.runtime === choice.runtime &&
        accepts(a, choice),
    );
  function updated(account: Account, result: Checked): Account {
    const { models, ...profile } = result;
    return {
      ...account,
      ...profile,
      checkedAt: new Date().toISOString(),
      models: result.status === "connected" ? (models ?? account.models) : [],
      modelError: result.status === "connected" && !models?.length,
    };
  }
  function manage(work: () => Promise<unknown>) {
    if (closed || operation || activation)
      throw new Error("Wait for the current operation to finish.");
    operation = work().finally(() => {
      operation = undefined;
      checking = [];
    });
    return operation;
  }
  function beginLogin(account: Account, isNew: boolean) {
    const runtime = account.runtime;
    const bin = detection[runtime]?.version && detection[runtime]?.path;
    if (!bin) throw new Error("Detect the runtime CLI before signing in.");
    const abort = new AbortController();
    const signal = abort.signal;
    const work = manage(async () => {
      controller = abort;
      login = { runtime, phase: "starting" };
      let provisioning = false;
      try {
        if (!isNew) {
          const existing = (await repo.list()).accounts.find(
            (a) => a.id === account.id,
          );
          if (!existing || existing.status === "connected")
            throw new Error("Sign out before reconnecting this account.");
          account = existing;
          await save(
            updated(account, {
              status: "needs-sign-in",
              identity: account.identity,
              plan: account.plan,
            }),
          );
          provisioning = true;
          await provider.clear(account);
        } else {
          await save(account);
          provisioning = true;
        }
        signal.throwIfAborted();
        login = { runtime, phase: "signing-in" };
        const result = await provider.signIn(account, bin, {
          signal,
          waitForCode(submit) {
            if (!signal.aborted) {
              submitCode = submit;
              login = { runtime, phase: "signing-in", needsCode: true };
            }
          },
          verifying() {
            if (!signal.aborted) login = { runtime, phase: "verifying" };
          },
        });
        if (
          result.status !== "connected" ||
          (account.identity &&
            result.identity !== account.identity &&
            (runtime !== "claude" || result.identity !== null))
        )
          throw new Error("Account verification failed.");
        signal.throwIfAborted();
        const { accounts } = await repo.list();
        signal.throwIfAborted();
        // After verification and before the durable write, sign-in has completed.
        controller = undefined;
        await save(
          updated(
            {
              ...account,
              isDefault:
                account.isDefault ||
                !accounts.some(
                  (a) =>
                    a.runtime === runtime &&
                    a.isDefault &&
                    a.status === "connected",
                ),
            },
            result,
          ),
        );
        login = null;
      } catch (error) {
        const cleaned =
          !provisioning ||
          (await provider.clear(account).then(
            () => true,
            () => false,
          ));
        let removed = cleaned;
        if (provisioning && isNew) {
          // Keep the provisional reference if credentials could not be removed.
          if (cleaned)
            removed = await repo
              .write({ type: "runtime.delete", id: account.id })
              .then(
                () => true,
                () => false,
              );
          else
            await save({ ...account, status: "error" }).catch(() => undefined);
        }
        login =
          signal.aborted && removed
            ? null
            : {
                runtime,
                phase: "error",
                error: removed
                  ? error instanceof CredentialEncryptionUnavailable
                    ? error.message
                    : "Sign-in could not be verified. Check the browser and CLI, then try again."
                  : "Credential cleanup failed. Remove the account before trying again.",
              };
      } finally {
        submitCode = undefined;
        controller = undefined;
      }
    });
    void work.catch(() => undefined);
  }

  return {
    checks: (Object.keys(runtimes) as RuntimeId[]).map((id) =>
      runtimeCheck(id, runtimes[id].label, detect),
    ),
    start() {
      closed = false;
    },
    async stop() {
      closed = true;
      controller?.abort();
      await operation?.catch(() => undefined);
    },
    health: () => "healthy" as const,
    state,
    updateDetection(id: RuntimeId, value: Detection) {
      detection[id] = value;
    },
    async chatLaunch(choice: Binding) {
      const current = await state();
      const account = current.accounts.find(
        (account) =>
          account.id === choice.accountId && account.runtime === choice.runtime,
      );
      if (account?.status !== "connected") return undefined;
      const detected = current.detection[choice.runtime];
      if (
        !detected?.version ||
        current.checking.includes(account.id) ||
        !accepts(account, choice) ||
        !provider.chatEnvironment
      )
        throw new Error("The runtime is not ready for chat.");
      const env = await provider.chatEnvironment(account);
      return env && { bin: detected.path, env };
    },
    /** A title uses the account and runtime bound to the agent's active definition. */
    async titleTarget(choice: Binding) {
      if (closed || !provider.chatEnvironment) return undefined;
      const current = await state();
      const { runtime, accountId } = choice;
      const bin = current.detection[runtime];
      if (!bin?.version) return undefined;
      const account = connectedAccounts(current).find(
        (a) => a.runtime === runtime && a.id === accountId,
      );
      if (!account || closed) return undefined;
      const cheap = cheapTitleSettings[runtime];
      const model = cheap.models
        .map((id) => account.models.find((m) => m.id === id))
        .find((m) => m !== undefined);
      const selection = model
        ? {
            model: model.id,
            effort:
              cheap.efforts.find((effort) => model.efforts.includes(effort)) ??
              model.defaultEffort ??
              model.efforts[0] ??
              null,
          }
        : { model: choice.model, effort: choice.effort };
      if (!accepts(account, selection)) return undefined;
      const env = await provider.chatEnvironment(account);
      if (!env || closed) return undefined;
      const values: Record<string, string> = {};
      for (const [key, value] of Object.entries(env))
        if (value !== undefined) values[key] = value;
      return { runtime, accountId, ...selection, bin: bin.path, env: values };
    },
    async eligible(choice: Binding) {
      return eligible(await state(), choice);
    },
    async withBinding<T>(choice: Binding, run: () => Promise<T>) {
      if (closed || operation || activation) return undefined;
      activation = true;
      try {
        if (eligible(await state(), choice)) return await run();
      } finally {
        activation = false;
      }
    },
    async action(action: RuntimeAction) {
      switch (action.type) {
        case "cancel":
          if (controller) {
            if (login) login = { runtime: login.runtime, phase: "canceling" };
            controller.abort();
          } else if (login?.phase === "error") login = null;
          return;
        case "code":
          if (login?.phase === "signing-in") await submitCode?.();
          return;
        case "add":
          beginLogin(
            {
              id: randomUUID(),
              runtime: action.runtime,
              label: action.label,
              identity: null,
              plan: null,
              status: "needs-sign-in",
              checkedAt: new Date().toISOString(),
              models: [],
              modelError: false,
              isDefault: false,
            },
            true,
          );
          return;
        case "detect":
          await manage(async () => {
            const [claude, codex] = await Promise.allSettled([
              provider.detect("claude"),
              provider.detect("codex"),
            ]);
            if (claude.status === "rejected") throw claude.reason;
            if (codex.status === "rejected") throw codex.reason;
            detection.claude = claude.value;
            detection.codex = codex.value;
          });
          return;
        case "reconnect": {
          const account = (await repo.list()).accounts.find(
            (a) => a.id === action.id,
          );
          if (!account || account.status === "connected")
            throw new Error("Sign out before reconnecting this account.");
          beginLogin(account, false);
          return;
        }
      }
      await manage(async () => {
        const current = await state();
        if (action.type === "selection") {
          const accounts = connectedAccounts(current).filter(
            (a) => a.runtime === action.runtime,
          );
          const account = accounts.find((a) => a.isDefault) ?? accounts[0];
          if (!account || !accepts(account, action.selection))
            throw new Error("Choose a supported model and effort.");
          await repo.write({
            type: "runtime.default",
            runtime: action.runtime,
            selection: action.selection,
          });
          return;
        }
        const account = current.accounts.find((a) => a.id === action.id);
        if (!account) throw new Error("Account no longer exists.");
        if (action.type === "rename") {
          if (account.status !== "connected")
            throw new Error("Connect the account before renaming it.");
          await save({ ...account, label: action.label });
        } else if (action.type === "default") {
          if (!connectedAccounts(current).some((a) => a.id === account.id))
            throw new Error("Verify the account before making it the default.");
          await save({ ...account, isDefault: true });
        } else if (action.type === "remove" || action.type === "sign-out") {
          await save(updated(account, { ...account, status: "needs-sign-in" }));
          try {
            if (account.runtime === "codex") await quiesceUsage?.(account.id);
            await provider.clear(account);
          } finally {
            if (account.runtime === "codex") await revokeUsage?.(account.id);
          }
          if (action.type === "remove")
            await repo.write({ type: "runtime.delete", id: account.id });
        } else {
          checking = [account.id];
          const bin = await detect(account.runtime);
          let checked: Checked = {
            status: "error",
            identity: account.identity,
            plan: account.plan,
          };
          if (bin?.version) {
            // Codex verification can also refresh the shared account file.
            if (account.runtime === "codex") await quiesceUsage?.(account.id);
            try {
              checked = await provider.check(account, bin.path);
            } catch {
              /* Do not keep an account eligible after a failed verification. */
            }
          }
          if (account.runtime === "claude") {
            checked = {
              ...checked,
              identity: checked.identity ?? account.identity,
              plan: checked.plan ?? account.plan,
            };
          }
          await save(updated(account, checked));
        }
      });
    },
  };
}

export type Runtimes = ReturnType<typeof loadRuntimes>;
