import { EventEmitter } from "node:events";
import type { Display, Rectangle } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import {
  refreshWindowOnDisplayMove,
  restoreWindowState,
} from "../src/main/window-state";

const laptop = { x: 0, y: 25, width: 1440, height: 875 };
const external = { x: -300, y: -1080, width: 1920, height: 1080 };
const saved = { x: 100, y: -950, width: 1200, height: 820, maximized: true };
const screenWith = (...areas: Rectangle[]) => ({
  getAllDisplays: () => areas.map((workArea) => ({ workArea }) as Display),
});

it("restores normal bounds and the maximized flag on a display above the primary", () => {
  const { maximized, ...bounds } = saved;
  expect(restoreWindowState(saved, screenWith(laptop, external))).toEqual({
    bounds,
    maximized,
  });
});

it.each([
  saved,
  { ...saved, y: 25 - saved.height },
  { ...saved, y: 100, width: -1 },
  { ...saved, y: 100, height: 800.5 },
  { ...saved, y: 100, maximized: "false" },
  null,
])("falls back for off-screen or invalid saved state (%j)", (state) => {
  expect(restoreWindowState(state, screenWith(laptop))).toBeUndefined();
});

it("respects minimum dimensions and keeps partially visible bounds usable", () => {
  expect(
    restoreWindowState(
      { ...saved, x: -10, y: 0, width: 500, height: 400 },
      screenWith(laptop),
    ),
  ).toEqual({
    bounds: { x: 0, y: 25, width: 740, height: 600 },
    maximized: true,
  });
});

function mockWindow(focused = true) {
  vi.useFakeTimers();
  let bounds = laptop;
  let visible = true;
  const window = Object.assign(new EventEmitter(), {
    getBounds: () => bounds,
    isVisible: vi.fn(() => visible),
    isFocused: () => focused,
    isFullScreen: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    hide: vi.fn(() => {
      visible = false;
    }),
    show: vi.fn(() => {
      visible = true;
    }),
    showInactive: vi.fn(),
  });
  const getDisplayMatching = vi.fn(
    (bounds: Rectangle) => ({ id: bounds.y < 0 ? 2 : 1 }) as Display,
  );
  refreshWindowOnDisplayMove(window, { getDisplayMatching });
  return {
    window,
    moveTo(next: Rectangle) {
      bounds = next;
      window.emit("moved");
    },
  };
}

afterEach(() => vi.useRealTimers());

it("refreshes only once per display change and restores focus after 50 ms", () => {
  const { window, moveTo } = mockWindow();
  moveTo(laptop);
  expect(window.hide).not.toHaveBeenCalled();
  moveTo(external);
  moveTo(external);
  expect(window.hide).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(49);
  expect(window.show).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(window.show).toHaveBeenCalledTimes(1);
  expect(window.showInactive).not.toHaveBeenCalled();
  moveTo(laptop);
  expect(window.hide).toHaveBeenCalledTimes(2);
});

it("does not focus a previously inactive window", () => {
  const { window, moveTo } = mockWindow(false);
  moveTo(external);
  vi.advanceTimersByTime(50);
  expect(window.showInactive).toHaveBeenCalledTimes(1);
  expect(window.show).not.toHaveBeenCalled();
});

it.each(["isFullScreen", "isMinimized", "isVisible"] as const)(
  "skips refreshing when blocked by %s",
  (method) => {
    const { window, moveTo } = mockWindow();
    window[method].mockReturnValue(method !== "isVisible");
    moveTo(external);
    vi.advanceTimersByTime(50);
    expect(window.hide).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
  },
);

it("does not re-show a closed window", () => {
  const { window, moveTo } = mockWindow();
  moveTo(external);
  window.emit("closed");
  vi.advanceTimersByTime(50);
  expect(window.show).not.toHaveBeenCalled();
});
