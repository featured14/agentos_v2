import { app, BrowserWindow, dialog } from "electron";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { startApp } from "../src/main/app";
import { sandboxCheck } from "../src/main/runtime-checks";

const directory = process.env.AGENTOS_E2E_USER_DATA;
if (
  !process.argv.includes("--agentos-e2e") ||
  !directory ||
  !isAbsolute(directory)
)
  throw new Error("The shell fixture requires explicitly isolated test data");
mkdirSync(directory, { recursive: true, mode: 0o700 });
const workspace = join(directory, "workspace");
mkdirSync(workspace, { recursive: true, mode: 0o700 });
dialog.showOpenDialog = async () => ({
  canceled: false,
  filePaths: [workspace],
});
app.setPath("userData", directory);
if (process.platform === "darwin") {
  app.setActivationPolicy("accessory");
  app.dock?.hide();
}
// Native confirmation reasons, read by the spec through app.evaluate.
const confirmations: string[] = [];
Object.assign(globalThis, { agentosConfirmations: confirmations });
startApp(
  {
    available: () => true,
    confirm: async (reason) => {
      confirmations.push(reason);
    },
  },
  join(__dirname, "../out"),
  (options) =>
    new BrowserWindow({
      ...options,
      show: false,
      focusable: false,
      paintWhenInitiallyHidden: true,
    }),
  () => {
    const checked = {
      status: "connected" as const,
      identity: "fixture@example.test",
      plan: "Fixture",
      models: [
        {
          id: "fixture-model",
          label: "Fixture live model",
          efforts: ["medium", "high"],
          defaultEffort: "medium",
        },
      ],
    };
    return {
      async detect(runtime) {
        const path = "/fixture/" + runtime;
        if (runtime !== "codex") return { path, version: "1.2.3" };
        const version = await readFile(
          join(directory, "codex-version"),
          "utf8",
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return "1.2.3";
        });
        if (version === "error") throw new Error("Fixture detection failed");
        return { path, version };
      },
      signIn: async (_profile, _bin, login) => {
        login.verifying();
        return checked;
      },
      // Verification still succeeds when a model refresh cannot load the catalog.
      check: () => Promise.resolve({ ...checked, models: undefined }),
      chatEnvironment: () => Promise.resolve({}),
      clear: () => Promise.resolve(),
    };
  },
  // The fixture runtimes can't run real turns, so e2e always covers the
  // "live chat isn't enabled yet" state, whatever the host supports.
  {
    ...sandboxCheck,
    run: () => ({
      state: "warning",
      detail: "Seatbelt is unavailable. Live chat is disabled.",
    }),
  },
);
