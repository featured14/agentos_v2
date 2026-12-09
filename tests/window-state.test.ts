import type { Display, Rectangle } from "electron";
import { expect, it } from "vitest";
import { restoreWindowState } from "../src/main/window-state";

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
