// WCAG AA contrast check of the circadian theme: every foreground/background
// pair at the four palettes and at sampled points of every transition.
// Usage: npm run check:contrast   (exit code 1 when a pair fails)
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/renderer/theme/circadian.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  write: false,
});
const theme = await import(
  `data:text/javascript,${encodeURIComponent(bundle.outputFiles[0].text)}`
);
const {
  blendAt,
  contrast,
  hexToRgb,
  mixOklab,
  phases,
  resolveBlend,
  schedule,
} = theme;

// Fixed colours from shadcn.css, the same in every phase.
const fixed = {
  success: "#9ad6a9",
  warning: "#ffc478",
  destructive: "#ffa3a3",
  "status-idea": "#cdb4ff",
  "status-todo": "#c3ccd6",
  "status-in-progress": "#8fbcff",
  "status-done": "#9ad6a9",
  "status-wont-do": "#f4a6b8",
};
const surfaces = [
  "background",
  "sidebar",
  "chat-background",
  "surface",
  "surface-hover",
  "composer",
];
// [foreground, background, minimum ratio, what it is]
const pairs = [
  ...["text-primary", "text-secondary", "text-muted"].flatMap((text) =>
    surfaces.map((surface) => [text, surface, 4.5, "text"]),
  ),
  ["text-primary", "surface-selected", 4.5, "selected row text"],
  // Emphasis on tinted or hovered surfaces (Memory activity, a selected
  // memory's match note) uses accent-strong: accent is under 4.5:1 there.
  ["accent-strong", "accent tint", 4.5, "emphasis on an accent tint"],
  ["accent-strong", "surface-hover", 4.5, "emphasis on a selected row"],
  ["accent", "composer", 3, "hovered select border (non-text)"],
  ["on-accent", "accent", 4.5, "accent button text"],
  ["on-accent", "accent-strong", 4.5, "accent button text"],
  ...["background", "surface", "chat-background", "sidebar"].map((surface) => [
    "accent",
    surface,
    4.5,
    "links, active tabs",
  ]),
  ...["background", "surface", "composer", "chat-background"].map((surface) => [
    "control-border",
    surface,
    3,
    "control boundary (non-text)",
  ]),
  ...["background", "chat-background"].map((surface) => [
    "accent",
    surface,
    3,
    "focus ring (non-text)",
  ]),
  ...Object.keys(fixed).flatMap((status) =>
    ["background", "surface", "surface-hover", "chat-background"].map(
      (surface) => [status, surface, 4.5, "status / feedback text"],
    ),
  ),
];

// The wave band: text there sits over the wave. Worst case (brightest):
// full crest glow coverage, the glow colour (wave colour lifted towards
// accent-strong, as in layout.css) composited at the layer opacity, half of
// it in the chat column.
const waveRegions = [
  ["background", 1],
  ["sidebar", 1],
  ["chat-background", 0.5],
];
// text-muted is left out here: no UI text uses it yet (muted-foreground is
// text-secondary), and over the Aurora crest it would be below 4.5:1.
pairs.push(
  ...["text-primary", "text-secondary"].flatMap((text) =>
    waveRegions.map(([region]) => [
      text,
      `${region} under the wave`,
      4.5,
      "text over the wave band",
    ]),
  ),
);
const over = (bg, fg, alpha) =>
  "#" +
  hexToRgb(bg)
    .map((c, i) =>
      Math.round((c * (1 - alpha) + hexToRgb(fg)[i] * alpha) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
function withWave(resolved) {
  const p = { ...resolved.palette };
  // bg-[color-mix(in_srgb,var(--primary)_8%,var(--card))]
  p["accent tint"] = over(p.surface, p.accent, 0.08);
  const glow = mixOklab(p["wave-color"], p["accent-strong"], 0.4);
  for (const [region, intensity] of waveRegions)
    p[`${region} under the wave`] = over(
      p[region],
      glow,
      resolved.wave.opacity * intensity,
    );
  return { ...resolved, palette: p };
}

const samples = [
  ...phases.map((phase) => ({
    label: phase,
    resolved: withWave(resolveBlend({ from: phase, to: phase, progress: 0 })),
  })),
  ...schedule.flatMap((s) =>
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((p) => {
      const minute = s.start + (s.end - s.start) * p;
      const hh = String(Math.floor(minute / 60)).padStart(2, "0");
      const mm = String(Math.round(minute % 60)).padStart(2, "0");
      return {
        label: `${s.from}→${s.to} ${hh}:${mm}`,
        resolved: withWave(resolveBlend(blendAt(minute))),
      };
    }),
  ),
];

const colour = (palette, name) => palette[name] ?? fixed[name];
const failures = [];
const lowest = new Map();
for (const { label, resolved } of samples)
  for (const [fg, bg, min, kind] of pairs) {
    const ratio = contrast(
      colour(resolved.palette, fg),
      colour(resolved.palette, bg),
    );
    const key = `${fg} on ${bg}`;
    const seen = lowest.get(key);
    if (!seen || ratio < seen.ratio)
      lowest.set(key, { ratio, label, min, kind });
    if (ratio < min) failures.push({ key, label, ratio, min, kind });
  }

console.log(
  `${samples.length} samples (4 palettes + 9 points per transition), ${pairs.length} pairs\n`,
);
console.log("Lowest ratio per pair:");
for (const [key, { ratio, label, min, kind }] of [...lowest].sort(
  (a, b) => a[1].ratio / a[1].min - b[1].ratio / b[1].min,
))
  console.log(
    `  ${ratio >= min ? "ok  " : "FAIL"} ${ratio.toFixed(2).padStart(5)} (min ${min}) ${key.padEnd(36)} at ${label.padEnd(22)} ${kind}`,
  );
console.log(
  failures.length
    ? `\n${failures.length} failing samples`
    : "\nAll pairs pass WCAG AA at every sample.",
);
process.exitCode = failures.length ? 1 : 0;
