import { systemPreferences } from "electron";
import { startApp } from "./app";

startApp({
  available: () =>
    process.platform === "darwin" && systemPreferences.canPromptTouchID(),
  confirm: (reason) => systemPreferences.promptTouchID(reason),
});
