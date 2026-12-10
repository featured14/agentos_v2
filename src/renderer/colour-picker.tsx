import {
  useId,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { ChevronDown } from "lucide-react";
import { colors, hex, type Draft } from "../shared/draft";
import { colourToHex, hexToColour, unit, type Colour } from "./colour";
import { Label } from "./components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./components/ui/popover";
import { Button, Input } from "./ui/controls";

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
      // The saturation area itself is not focusable: hand focus to its slider.
      const area = event.currentTarget;
      (area.matches("[role=slider]")
        ? area
        : area.querySelector<HTMLElement>("[role=slider]")
      )?.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      move(event);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
    },
    // Keep the focus given above instead of moving it to the popover.
    onMouseDown(event: MouseEvent<HTMLDivElement>) {
      event.preventDefault();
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
  const id = useId();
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
  const preset = Object.values(colors).some(
    (code) => code === actual.toLowerCase(),
  );
  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      className="flex min-w-0 flex-col gap-2"
    >
      <Label id={`${id}-label`} asChild>
        <span>Colour</span>
      </Label>
      <div className="flex flex-wrap items-center gap-1">
        {Object.entries(colors).map(([label, code]) => (
          <Button
            variant="ghost"
            size="icon-sm"
            key={label}
            aria-label={label}
            title={label}
            aria-pressed={actual.toLowerCase() === code}
            className="rounded-full aria-pressed:ring-2 aria-pressed:ring-ring"
            onClick={() => enter(code)}
          >
            <span
              className="block size-5 rounded-full"
              style={{ backgroundColor: code }}
            />
          </Button>
        ))}
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              aria-label="Custom colour"
              aria-pressed={!preset}
              className="ml-1 gap-2 px-2 font-mono text-xs aria-pressed:border-ring"
            >
              <span
                className="block size-4 rounded-full border"
                style={{ backgroundColor: actual }}
              />
              {actual.toLowerCase()}
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="flex w-60 flex-col gap-3 p-3"
          >
            <div
              className={`${track} h-32`}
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
                    const next = keyboardValue(
                      event,
                      percent(colour[axis]),
                      100,
                    );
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
              className={`${track} h-3`}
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
            <div className="flex items-center gap-2">
              <span
                className="block size-8 shrink-0 rounded-md border"
                style={{ backgroundColor: actual }}
              />
              <Input
                aria-label="Hex colour"
                className="h-8 font-mono"
                value={custom}
                maxLength={7}
                spellCheck={false}
                aria-invalid={!hex.safeParse(custom).success}
                onChange={(event) => enter(event.currentTarget.value)}
              />
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
