import type { BrowserWindow, Rectangle, Screen } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

export const minWidth = 740;
export const minHeight = 600;

const savedState = z.object({
  x: z.int32(),
  y: z.int32(),
  width: z.int32().positive(),
  height: z.int32().positive(),
  maximized: z.boolean(),
});

export function restoreWindowState(
  value: unknown,
  displays: Pick<Screen, "getAllDisplays">,
) {
  const saved = savedState.safeParse(value);
  if (!saved.success) return;
  const { x, y, width, height, maximized } = saved.data;
  let best: Rectangle | undefined;
  let largestOverlap = 0;
  for (const { workArea } of displays.getAllDisplays()) {
    const overlapWidth =
      Math.min(x + width, workArea.x + workArea.width) -
      Math.max(x, workArea.x);
    const overlapHeight =
      Math.min(y + height, workArea.y + workArea.height) -
      Math.max(y, workArea.y);
    const overlap = Math.max(0, overlapWidth) * Math.max(0, overlapHeight);
    if (overlap > largestOverlap) {
      largestOverlap = overlap;
      best = workArea;
    }
  }
  if (!best) return;

  // Keep the title bar reachable if the display's usable area has changed.
  const fittedWidth = Math.max(minWidth, Math.min(width, best.width));
  const fittedHeight = Math.max(minHeight, Math.min(height, best.height));
  return {
    bounds: {
      x: Math.max(best.x, Math.min(x, best.x + best.width - fittedWidth)),
      y: Math.max(best.y, Math.min(y, best.y + best.height - fittedHeight)),
      width: fittedWidth,
      height: fittedHeight,
    },
    maximized,
  };
}

export function readWindowState(path: string, displays: Screen) {
  try {
    return restoreWindowState(JSON.parse(readFileSync(path, "utf8")), displays);
  } catch {
    // Missing or unreadable preferences should not prevent startup.
    return undefined;
  }
}

export function saveWindowState(window: BrowserWindow, path: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    try {
      const state = {
        ...window.getNormalBounds(),
        maximized: window.isMaximized(),
      };
      writeFileSync(path + ".tmp", JSON.stringify(state));
      renameSync(path + ".tmp", path);
    } catch (error) {
      console.warn("Could not save window bounds:", error);
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 250);
  };
  window.on("move", schedule);
  window.on("resize", schedule);
  window.on("maximize", schedule);
  window.on("unmaximize", schedule);
  window.on("close", save);
  window.once("closed", () => clearTimeout(timer));
}

export function refreshWindowOnDisplayMove(
  window: Pick<
    BrowserWindow,
    | "getBounds"
    | "isVisible"
    | "isFocused"
    | "isFullScreen"
    | "isMinimized"
    | "hide"
    | "show"
    | "showInactive"
  > & {
    on(event: "moved", listener: () => void): void;
    once(event: "closed", listener: () => void): void;
  },
  displays: Pick<Screen, "getDisplayMatching">,
) {
  let display = displays.getDisplayMatching(window.getBounds()).id;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Chromium on macOS can keep a stale window origin after a display move.
  // Remove this hide/show workaround on Electron 46 stable (verified fixed in
  // https://github.com/electron/electron/releases/tag/v46.0.0-beta.2).
  window.on("moved", () => {
    const next = displays.getDisplayMatching(window.getBounds()).id;
    if (next === display) return;
    display = next;
    if (
      timer ||
      !window.isVisible() ||
      window.isFullScreen() ||
      window.isMinimized()
    )
      return;

    const focused = window.isFocused();
    window.hide();
    timer = setTimeout(() => {
      timer = undefined;
      if (window.isFullScreen() || window.isMinimized()) return;
      if (focused) window.show();
      else window.showInactive();
    }, 50);
  });
  window.once("closed", () => clearTimeout(timer));
}
