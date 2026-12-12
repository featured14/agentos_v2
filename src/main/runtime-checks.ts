import { seatbeltAvailable } from "../core/seatbelt";
import type { Detection, RuntimeId } from "../shared/runtimes";
import type { CheckProvider } from "../core/startup";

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
