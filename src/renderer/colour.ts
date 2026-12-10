export type Colour = { h: number; s: number; v: number };

export function unit(value: number) {
  return Math.min(1, Math.max(0, value));
}

export function hexToColour(hex: string, previousHue = 0): Colour {
  const rgb = parseInt(hex.slice(1), 16);
  const r = (rgb >> 16) / 255;
  const g = ((rgb >> 8) & 255) / 255;
  const b = (rgb & 255) / 255;
  const v = Math.max(r, g, b);
  const delta = v - Math.min(r, g, b);
  if (!delta) return { h: previousHue, s: 0, v };
  const sector =
    v === r
      ? (g - b) / delta
      : v === g
        ? 2 + (b - r) / delta
        : 4 + (r - g) / delta;
  return { h: (sector * 60 + 360) % 360, s: delta / v, v };
}

export function colourToHex({ h, s, v }: Colour) {
  return (
    "#" +
    [5, 3, 1]
      .map((offset) => {
        const k = (offset + h / 60) % 6;
        const channel = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
        return Math.round(channel * 255)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}
