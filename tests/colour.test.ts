import { expect, it } from "vitest";
import { colors } from "../src/shared/draft";
import { colourToHex, hexToColour, unit } from "../src/renderer/colour";

it.each([...Object.values(colors), "#abcdef", "#000000", "#ffffff", "#ff0001"])(
  "round-trips the picker colour %s through hex",
  (hex) => expect(colourToHex(hexToColour(hex))).toBe(hex),
);

it("preserves the selected hue when entering gray", () => {
  const gray = hexToColour("#808080", 120);
  expect(gray).toEqual({ h: 120, s: 0, v: 128 / 255 });
  expect(colourToHex({ ...gray, s: 1 })).toBe("#008000");
});

it("clamps dragging past the gradient edges", () => {
  expect(unit(-0.2)).toBe(0);
  expect(unit(1.2)).toBe(1);
  expect(unit(0.5)).toBe(0.5);
});
