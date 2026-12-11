/* Keeps the circadian theme current in the renderer: once a minute, and at
   once when the window comes back (focus, visibility, wake from sleep),
   which also picks up a time zone change. */
import { useSyncExternalStore } from "react";
import { settingKey, type Resolved, type ThemeSetting } from "./circadian";
import { applyTheme, readSetting } from "./apply";

type Snapshot = { setting: ThemeSetting; resolved: Resolved };

let setting = readSetting();
let snapshot: Snapshot = {
  setting,
  resolved: applyTheme(setting, new Date()),
};
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function refresh() {
  snapshot = { setting, resolved: applyTheme(setting, new Date()) };
  for (const listener of listeners) listener();
  // Next tick just after the next minute starts; a late tick (sleep) just
  // recomputes from the clock.
  clearTimeout(timer);
  const now = new Date();
  timer = setTimeout(
    refresh,
    60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50,
  );
}

let started = false;
export function startTheme() {
  if (started) return;
  started = true;
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
  });
  refresh();
}

export function setThemeSetting(next: ThemeSetting) {
  setting = next;
  try {
    localStorage.setItem(settingKey, JSON.stringify(next));
  } catch {
    // Storage unavailable: the choice lasts for this session only.
  }
  refresh();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useTheme() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
