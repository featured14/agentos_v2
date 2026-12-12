import { seatbeltAvailable } from "../core/seatbelt";
import { runtimeId } from "../shared/runtimes";
import type { Detection, RuntimeId } from "../shared/runtimes";
import type { CheckProvider, StartupChecks } from "../core/startup";

/** Coalesce publications, including ones arriving during the first checklist. */
export function runtimeCheckRefresh(
  checks: Pick<StartupChecks, "refresh">,
  startup: () => Promise<void> | undefined,
  refreshed: () => void,
  stopping: () => boolean,
) {
  let pending = false;
  let running = false;
  return () => {
    pending = true;
    if (running) return;
    running = true;
    void (async () => {
      try {
        await startup();
        while (pending && !stopping()) {
          pending = false;
          await checks.refresh(runtimeId.options);
          if (!stopping()) refreshed();
        }
      } finally {
        running = false;
      }
    })();
  };
}

export function runtimeCheck(
  id: RuntimeId,
  label: string,
  detect: (id: RuntimeId) => Promise<Detection>,
): CheckProvider {
  return {
    id,
    label,
    async run() {
      const found = await detect(id);
      return found?.version
        ? { state: "pass", detail: `${found.path} · v${found.version}` }
        : {
            state: "warning",
            detail: found
              ? `${found.path} · Version unavailable. Check System > Updates.`
              : `${label} is unavailable. Check System > Updates.`,
          };
    },
  };
}

export const sandboxCheck: CheckProvider = {
  id: "sandbox",
  label: "Sandbox launcher",
  async run() {
    return (await seatbeltAvailable())
      ? { state: "pass", detail: "Seatbelt can confine runtime processes." }
      : {
          state: "warning",
          detail: "Seatbelt is unavailable. Live chat is disabled.",
        };
  },
};
