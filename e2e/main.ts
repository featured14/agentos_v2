import { app } from "electron";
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
app.setPath("userData", directory);
startApp(
  {
    available: () => true,
    confirm: () => Promise.resolve(),
  },
  join(__dirname, "../out"),
);
