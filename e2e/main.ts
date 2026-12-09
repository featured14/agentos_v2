import { app, BrowserWindow, dialog } from "electron";
import { mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { startApp } from "../src/main/app";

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
startApp(
  {
    available: () => true,
    confirm: () => Promise.resolve(),
  },
  join(__dirname, "../out"),
  (options) =>
    new BrowserWindow({
      ...options,
      show: false,
      focusable: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        ...options.webPreferences,
        // Keep CSS transitions running without showing the test window.
        backgroundThrottling: false,
      },
    }),
);
