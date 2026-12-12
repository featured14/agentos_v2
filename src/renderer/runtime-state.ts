import type { RuntimeState } from "../shared/runtimes";
import type { Shell } from "../shared/shell";

/** Serialized, coalesced reads. Idle Settings has no timer; only an active
 * sign-in keeps a slow fallback for provider progress between callbacks. */
export function runtimeStateSource(
  shell: Pick<Shell, "runtimes" | "onRuntimesChanged">,
) {
  let state: RuntimeState | undefined;
  let key: string | undefined;
  let live = false;
  let pending: Promise<boolean> | undefined;
  let again = false;
  let fallback: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<() => void>();
  async function refresh(): Promise<boolean> {
    if (pending) {
      again = true;
      return pending;
    }
    pending = (async () => {
      let ok = true;
      do {
        again = false;
        let next: RuntimeState | undefined;
        try {
          next = await shell.runtimes();
        } catch {
          ok = false;
        }
        if (!live) break;
        const nextKey = JSON.stringify(next);
        if (key !== nextKey) {
          key = nextKey;
          state = next;
          listeners.forEach((listener) => listener());
        }
        const active = next?.login && next.login.phase !== "error";
        if (active && !fallback)
          fallback = setInterval(() => void refresh(), 2500);
        else if (!active && fallback) {
          clearInterval(fallback);
          fallback = undefined;
        }
      } while (live && again);
      return ok;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  }
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    connect() {
      live = true;
      const unsubscribe = shell.onRuntimesChanged(() => void refresh());
      void refresh();
      return () => {
        live = false;
        again = false;
        unsubscribe();
        clearInterval(fallback);
        fallback = undefined;
      };
    },
  };
}
