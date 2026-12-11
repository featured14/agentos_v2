import { expect, it } from "vitest";
import {
  blendAt,
  contrast,
  hexToRgb,
  waves,
  cssVariables,
  mixOklab,
  palettes,
  parseSetting,
  phases,
  resolveBlend,
  resolveSetting,
  smoothstep,
} from "../src/renderer/theme/circadian";

it.each([
  [3 * 60, "eclipse", "eclipse", 0],
  [7 * 60, "eclipse", "aurora", 0.5],
  [9 * 60, "aurora", "aurora", 0],
  [13 * 60, "zenith", "zenith", 0],
  [15 * 60, "zenith", "horizon", 0.5],
  [16 * 60, "horizon", "horizon", 0],
  [20 * 60, "horizon", "eclipse", 0.5],
  [21 * 60, "eclipse", "eclipse", 0],
  [23 * 60 + 59, "eclipse", "eclipse", 0],
])("at minute %i blends %s → %s by %f", (minute, from, to, progress) => {
  expect(blendAt(minute)).toEqual({ from, to, progress });
});

it("eases transitions with smoothstep", () => {
  expect(smoothstep(0.25)).toBeCloseTo(0.15625);
  expect(blendAt(14 * 60 + 30).progress).toBeCloseTo(0.15625);
  expect(smoothstep(-1)).toBe(0);
  expect(smoothstep(2)).toBe(1);
});

it("blends in OKLab and keeps the anchors exact", () => {
  expect(mixOklab("#1B2A2F", "#24242A", 0)).toBe("#1b2a2f");
  expect(mixOklab("#1B2A2F", "#24242A", 1)).toBe("#24242a");
  expect(mixOklab("#000000", "#ffffff", 0.5)).toBe("#636363");
  const mid = resolveBlend({ from: "zenith", to: "horizon", progress: 0.5 });
  expect(mid.palette.background).not.toBe(palettes.zenith.background);
  expect(mid.wave.duration).toBe(74);
  expect(mid.wave.opacity).toBeCloseTo(0.17);
});

it("locks a palette or follows the clock from the setting", () => {
  const noon = new Date(2026, 11, 11, 12, 0);
  expect(resolveSetting({ mode: "eclipse", wave: true }, noon).palette).toEqual(
    palettes.eclipse,
  );
  expect(
    resolveSetting(
      { mode: "circadian", wave: true },
      new Date(2026, 11, 11, 15, 0),
    ),
  ).toMatchObject({ from: "zenith", to: "horizon", progress: 0.5 });
  const vars = new Map(
    cssVariables(
      resolveSetting({ mode: "circadian", wave: false }, noon),
      false,
    ),
  );
  expect(vars.get("--cd-background")).toBe(
    palettes.zenith.background.toLowerCase(),
  );
  expect(vars.get("--cd-wave-opacity")).toBe("0");
});

it.each([null, "", "{", "[]", '{"mode":"neon","clock":9999,"wave":"x"}'])(
  "falls back to safe defaults for a stored %j",
  (raw) => {
    expect(parseSetting(raw)).toEqual({ mode: "circadian", wave: true });
  },
);

it.each([
  ['{"mode":"auto","clock":900,"wave":false}', "circadian", false],
  ['{"mode":"auto","clock":null,"wave":true}', "circadian", true],
  ['{"mode":"horizon","clock":null,"wave":true}', "horizon", true],
  ['{"mode":"circadian","wave":false}', "circadian", false],
])("migrates the former dev control's %s", (raw, mode, wave) => {
  expect(parseSetting(raw)).toEqual({ mode, wave });
});

it.each(phases)("keeps %s text readable (WCAG AA)", (phase) => {
  const p = palettes[phase];
  for (const text of [p["text-primary"], p["text-secondary"], p["text-muted"]])
    for (const surface of [
      p.background,
      p.surface,
      p["chat-background"],
      p.sidebar,
    ])
      expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(p["on-accent"], p.accent)).toBeGreaterThanOrEqual(4.5);
});

it.each(phases)(
  "keeps %s secondary text readable over the brightest wave crest",
  (phase) => {
    const p = palettes[phase];
    // Worst case: full crest glow coverage at the layer opacity (sRGB).
    const glow = hexToRgb(mixOklab(p["wave-color"], p["accent-strong"], 0.4));
    const alpha = waves[phase].opacity;
    for (const region of [p.background, p.sidebar]) {
      const band =
        "#" +
        hexToRgb(region)
          .map((c, i) =>
            Math.round((c * (1 - alpha) + glow[i]! * alpha) * 255)
              .toString(16)
              .padStart(2, "0"),
          )
          .join("");
      expect(contrast(p["text-secondary"], band)).toBeGreaterThanOrEqual(4.5);
    }
  },
);
