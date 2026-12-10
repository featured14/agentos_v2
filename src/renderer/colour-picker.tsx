import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { colors, hex, type Draft } from "../shared/draft";
import { colourToHex, hexToColour, unit, type Colour } from "./colour";
import { Button, Field, Input } from "./ui/controls";

function drag(select: (x: number, y: number) => void) {
  function move(event: PointerEvent<HTMLDivElement>) {
    const { left, top, width, height } =
      event.currentTarget.getBoundingClientRect();
    select(
      unit((event.clientX - left) / width),
      unit((event.clientY - top) / height),
    );
  }
  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      move(event);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
    },
  };
}

function keyboardValue(event: KeyboardEvent, value: number, max: number) {
  switch (event.key) {
    case "Home":
      return 0;
    case "End":
      return max;
    case "ArrowUp":
    case "ArrowRight":
      return Math.min(max, value + 1);
    case "ArrowDown":
    case "ArrowLeft":
      return Math.max(0, value - 1);
  }
}

const track =
  "relative touch-none cursor-crosshair rounded-md border outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";
const thumb =
  "pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_black]";
const percent = (value: number) => Math.round(value * 100);

export function ColourPicker({
  value,
  change,
}: {
  value: Draft["color"];
  change(color: Draft["color"]): void;
}) {
  const actual = colors[value as keyof typeof colors] ?? value;
  const [custom, setCustom] = useState<string>(actual);
  const [colour, setColour] = useState(() => hexToColour(actual));

  function pick(next: Colour) {
    const code = colourToHex(next);
    setColour(next);
    setCustom(code);
    change(code);
  }

  function enter(code: string) {
    setCustom(code);
    if (!hex.safeParse(code).success) return;
    const next = hexToColour(code, colour.h);
    setColour(next);
    change(code.toLowerCase());
  }

  const { h, s, v } = colour;
  const hue = Math.min(359, Math.round(h));
  return (
    <fieldset className="flex w-52 min-w-0 max-w-full flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Agent colour</legend>
      <div
        className={`${track} h-24`}
        style={{
          background: `linear-gradient(transparent, black), linear-gradient(to right, white, hsl(${h} 100% 50%))`,
        }}
        {...drag((x, y) => pick({ h, s: x, v: 1 - y }))}
      >
        {(["s", "v"] as const).map((axis) => (
          <span
            key={axis}
            role="slider"
            tabIndex={0}
            aria-label={axis === "s" ? "Saturation" : "Brightness"}
            aria-orientation={axis === "s" ? "horizontal" : "vertical"}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent(colour[axis])}
            aria-valuetext={`${percent(colour[axis])}%`}
            className={`${thumb} outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring`}
            style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%` }}
            onKeyDown={(event) => {
              const next = keyboardValue(event, percent(colour[axis]), 100);
              if (next === undefined) return;
              event.preventDefault();
              pick({ ...colour, [axis]: next / 100 });
            }}
          />
        ))}
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={hue}
        aria-valuetext={`${hue} degrees`}
        className={`${track} h-4`}
        style={{
          background:
            "linear-gradient(to right, red, yellow, lime, cyan, blue, magenta, red)",
        }}
        {...drag((x) => pick({ h: Math.round(x * 359), s, v }))}
        onKeyDown={(event) => {
          const next = keyboardValue(event, hue, 359);
          if (next === undefined) return;
          event.preventDefault();
          pick({ h: next, s, v });
        }}
      >
        <span
          aria-hidden="true"
          className={thumb}
          style={{ left: `${(hue / 359) * 100}%` }}
        />
      </div>
      <div className="row">
        {Object.entries(colors).map(([label, code]) => (
          <Button
            variant="outline"
            size="icon-sm"
            key={label}
            aria-label={label}
            aria-pressed={actual.toLowerCase() === code}
            className="aria-pressed:border-ring aria-pressed:ring-[3px] aria-pressed:ring-ring/50"
            onClick={() => enter(code)}
          >
            <span
              className="block size-3.5 rounded-full"
              style={{ backgroundColor: code }}
            />
          </Button>
        ))}
      </div>
      <Field label="Hex colour">
        {(field) => (
          <Input
            id={field}
            className="w-28 font-mono"
            value={custom}
            maxLength={7}
            spellCheck={false}
            aria-invalid={!hex.safeParse(custom).success}
            onChange={(event) => enter(event.currentTarget.value)}
          />
        )}
      </Field>
    </fieldset>
  );
}
