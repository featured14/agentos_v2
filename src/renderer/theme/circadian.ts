/* Circadian Refined Dark: four muted dark palettes blended by local time.
   Pure functions only (no DOM), so the pre-paint boot script, the renderer
   and the unit tests share them. Spec:
   personal/AgentOS_v2/artifacts/circadian-theme/spec.md */

export const phases = ["aurora", "zenith", "horizon", "eclipse"] as const;
export type Phase = (typeof phases)[number];

export const tokens = [
  "background",
  "sidebar",
  "chat-background",
  "surface",
  "surface-hover",
  "surface-selected",
  "composer",
  "border",
  "control-border",
  "accent",
  "accent-strong",
  "on-accent",
  "text-primary",
  "text-secondary",
  "text-muted",
  "wave-color",
] as const;
export type Token = (typeof tokens)[number];
export type Palette = Record<Token, string>;

// Columns of the spec's token table, in `tokens` order.
const table: Record<Phase, string> = {
  aurora:
    "1E3042 182634 141F2B 233648 2B4053 365171 1A2937 34495B 71899D 83A9CB 9ABCDD 141F2B E1E7EE A9B8C7 99ABBE 5A8DB6",
  zenith:
    "1B2A2F 162126 141E23 1F2D32 293B40 2C5458 19252A 334349 69868A 82ADAF 9CC3C2 141E23 DEE5E6 A3B4B7 91A5A9 527D80",
  horizon:
    "24242A 202127 191B21 2B2B30 35343A 5F5148 22242A 3E3D43 8D8178 C2A17D D5B48E 191B21 E2DDD7 B5ADA5 A69D96 A17C58",
  eclipse:
    "1B1D27 16181F 13151C 22242E 2C2E39 433D56 1B1D26 343642 82788F A799B8 BCAECC 13151C D8D6DF A7A2B1 9894A5 75668F",
};

export const palettes = Object.fromEntries(
  phases.map((phase) => {
    const values = table[phase].split(" ");
    return [
      phase,
      Object.fromEntries(
        tokens.map((token, index) => [
          token,
          `#${values[index]!.toLowerCase()}`,
        ]),
      ),
    ];
  }),
) as Record<Phase, Palette>;

/** Ambient wave per phase: layer opacity and loop duration in seconds.
 *  The opacities are the spec's (30/25/20/12 %) times 0.75: with the crest
 *  glow, the spec's values put secondary text over the brightest crest
 *  below 4.5:1 in Aurora (scripts/circadian-contrast.mjs). The loops are
 *  twice the spec's (24/32/42/60 s): Bogdan wanted the waves half as fast. */
export const waves: Record<Phase, { opacity: number; duration: number }> = {
  aurora: { opacity: 0.225, duration: 48 },
  zenith: { opacity: 0.19, duration: 64 },
  horizon: { opacity: 0.15, duration: 84 },
  eclipse: { opacity: 0.09, duration: 120 },
};

export const phaseLabels: Record<Phase, string> = {
  aurora: "Aurora",
  zenith: "Zenith",
  horizon: "Horizon",
  eclipse: "Eclipse",
};

/** Transitions in minutes after local midnight; between them a phase holds. */
export const schedule: {
  start: number;
  end: number;
  from: Phase;
  to: Phase;
}[] = [
  { start: 360, end: 480, from: "eclipse", to: "aurora" },
  { start: 600, end: 720, from: "aurora", to: "zenith" },
  { start: 840, end: 960, from: "zenith", to: "horizon" },
  { start: 1140, end: 1260, from: "horizon", to: "eclipse" },
];

export type Blend = {
  from: Phase;
  to: Phase;
  /** Eased progress (smoothstep), 0 to 1. */
  progress: number;
};

export const smoothstep = (p: number) => {
  const x = Math.min(1, Math.max(0, p));
  return x * x * (3 - 2 * x);
};

/** Where the day cycle is at `minute` (0 to 1440, fractions allowed). */
export function blendAt(minute: number): Blend {
  const m = ((minute % 1440) + 1440) % 1440;
  const transition = schedule.find((s) => m >= s.start && m < s.end);
  if (transition)
    return {
      from: transition.from,
      to: transition.to,
      progress: smoothstep(
        (m - transition.start) / (transition.end - transition.start),
      ),
    };
  // A hold: the phase the last transition before `m` ended in.
  const last = [...schedule].reverse().find((s) => m >= s.end);
  const phase = (last ?? schedule[schedule.length - 1]!).to;
  return { from: phase, to: phase, progress: 0 };
}

export const minuteOf = (date: Date) =>
  date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

// OKLab (Björn Ottosson's matrices) for perceptual blending.
type Lab = [number, number, number];
const toLinear = (c: number) =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const fromLinear = (c: number) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function hexToOklab(hex: string): Lab {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Lab;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToHex([L, a, b]: Lab) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return (
    "#" +
    rgb
      .map((c) =>
        Math.round(Math.min(1, Math.max(0, fromLinear(c))) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

/** A perceptual blend of two hex colours: t = 0 is `a`, t = 1 is `b`. */
export function mixOklab(a: string, b: string, t: number) {
  if (t <= 0) return a.toLowerCase();
  if (t >= 1) return b.toLowerCase();
  const x = hexToOklab(a);
  const y = hexToOklab(b);
  return oklabToHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as Lab);
}

export type Resolved = Blend & {
  palette: Palette;
  wave: { opacity: number; duration: number };
};

export function resolveBlend(blend: Blend): Resolved {
  const { from, to, progress: t } = blend;
  const palette = Object.fromEntries(
    tokens.map((token) => [
      token,
      mixOklab(palettes[from][token], palettes[to][token], t),
    ]),
  ) as Palette;
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return {
    ...blend,
    palette,
    wave: {
      opacity: lerp(waves[from].opacity, waves[to].opacity),
      duration: lerp(waves[from].duration, waves[to].duration),
    },
  };
}

/** "Auto" follows the clock; a phase name locks that palette. */
export type ThemeMode = "auto" | Phase;
export type ThemeSetting = {
  mode: ThemeMode;
  /** Dev override of the clock in minutes after midnight (Auto only). */
  clock: number | null;
  wave: boolean;
};
export const defaultSetting: ThemeSetting = {
  mode: "auto",
  clock: null,
  wave: true,
};
export const settingKey = "agentos.circadian";

/** Parses the stored setting; anything malformed falls back to defaults. */
export function parseSetting(raw: string | null): ThemeSetting {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object") return defaultSetting;
    const { mode, clock, wave } = value as Record<string, unknown>;
    return {
      mode:
        mode === "auto" || phases.includes(mode as Phase)
          ? (mode as ThemeMode)
          : "auto",
      clock:
        typeof clock === "number" && clock >= 0 && clock <= 1440 ? clock : null,
      wave: wave !== false,
    };
  } catch {
    return defaultSetting;
  }
}

export function resolveSetting(setting: ThemeSetting, now: Date): Resolved {
  if (setting.mode !== "auto")
    return resolveBlend({ from: setting.mode, to: setting.mode, progress: 0 });
  return resolveBlend(blendAt(setting.clock ?? minuteOf(now)));
}

/** The CSS custom properties for a resolved theme (`--cd-<token>`). */
export function cssVariables(resolved: Resolved, wave: boolean) {
  const entries: [string, string][] = tokens.map((token) => [
    `--cd-${token}`,
    resolved.palette[token],
  ]);
  entries.push([
    "--cd-wave-opacity",
    wave ? resolved.wave.opacity.toFixed(3) : "0",
  ]);
  return entries;
}

// WCAG 2 relative luminance and contrast ratio.
export function luminance(hex: string) {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Lab;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
