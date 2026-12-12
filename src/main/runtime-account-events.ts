import { loadRuntimes } from "../runtimes/module";
import type { RuntimeProvider } from "../runtimes/provider";
import type {
  RuntimeAccountsChanged,
  RuntimeChangeReason,
} from "../shared/runtimes";

/** Account-state events belong at composition: keep credentials and provider
 * results in the kernel and push only an invalidation to the renderer. */
export function loadRuntimeAccounts(
  repo: Parameters<typeof loadRuntimes>[0],
  provider: RuntimeProvider,
  revokeUsage?: Parameters<typeof loadRuntimes>[2],
  quiesceUsage?: Parameters<typeof loadRuntimes>[3],
) {
  const listeners = new Set<(event: RuntimeAccountsChanged) => void>();
  const reasons = new Set<RuntimeChangeReason>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  function changed(reason: RuntimeChangeReason) {
    if (closed) return;
    reasons.add(reason);
    // Let the module finish assigning state after a provider/repository await.
    timer ??= setTimeout(() => {
      timer = undefined;
      const event = { reasons: [...reasons] };
      reasons.clear();
      listeners.forEach((listener) => listener(event));
    }, 0);
  }
  const runtimes = loadRuntimes(
    {
      ...repo,
      async write(request) {
        try {
          return await repo.write(request);
        } finally {
          changed("accounts");
        }
      },
    },
    {
      ...provider,
      async detect(id) {
        try {
          return await provider.detect(id);
        } finally {
          changed("detection");
        }
      },
      async check(...args) {
        changed("probe");
        try {
          return await provider.check(...args);
        } finally {
          changed("probe");
        }
      },
      async clear(profile) {
        try {
          return await provider.clear(profile);
        } finally {
          changed("login");
        }
      },
      async signIn(profile, bin, login) {
        changed("login");
        try {
          return await provider.signIn(profile, bin, {
            ...login,
            waitForCode(submit) {
              login.waitForCode(submit);
              changed("login");
            },
            verifying() {
              login.verifying();
              changed("login");
            },
          });
        } finally {
          changed("login");
        }
      },
    },
    revokeUsage,
    quiesceUsage,
  );
  const detections = new Map<string, string>();
  return {
    ...runtimes,
    start() {
      closed = false;
      runtimes.start();
    },
    async stop() {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      reasons.clear();
      await runtimes.stop();
    },
    onChanged(listener: (event: RuntimeAccountsChanged) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    updateDetection(...args: Parameters<typeof runtimes.updateDetection>) {
      runtimes.updateDetection(...args);
      const [id, detection] = args;
      const key = JSON.stringify(detection);
      if (detections.get(id) === key) return;
      detections.set(id, key);
      changed("detection");
    },
    async action(action: Parameters<typeof runtimes.action>[0]) {
      const result = runtimes.action(action);
      changed(action.type === "detect" ? "detection" : "accounts");
      try {
        return await result;
      } finally {
        changed(action.type === "detect" ? "detection" : "accounts");
      }
    },
  };
}
