/* Loaded as a blocking script in <head> (out/renderer/theme-boot.js), so the
   palette for the current time is on <html> before the first paint. The
   renderer bundle keeps it current afterwards (./controller.ts). */
import { applyTheme, readSetting } from "./apply";

applyTheme(readSetting(), new Date());
// Only this script sets it: e2e checks the head script really ran.
document.documentElement.dataset.circadianBoot = "";
