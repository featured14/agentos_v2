/* TEMPORARY dev control for trying the circadian theme: lock a palette or
   scrub the time of day. To remove it, delete this file and its use in
   app-sidebar.tsx (behind `showThemeDevSwitcher`). */
import { Palette } from "lucide-react";
import { useId } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { Label } from "../components/ui/label";
import { Button, Input, Switch } from "../ui/controls";
import { phaseLabels, phases, minuteOf, type ThemeMode } from "./circadian";
import { setThemeSetting, useTheme } from "./controller";

export const showThemeDevSwitcher = true;

const time = (minute: number) => {
  const m = Math.round(minute) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export function ThemeDevSwitcher({ className }: { className?: string }) {
  const { setting, resolved } = useTheme();
  const sliderId = useId();
  const waveId = useId();
  const minute = setting.clock ?? minuteOf(new Date());
  const status =
    resolved.from === resolved.to
      ? phaseLabels[resolved.from]
      : `${phaseLabels[resolved.from]} → ${phaseLabels[resolved.to]} · ${Math.round(resolved.progress * 100)}%`;
  const modes: [ThemeMode, string][] = [
    ["auto", "Auto"],
    ...phases.map((phase): [ThemeMode, string] => [phase, phaseLabels[phase]]),
  ];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={className}
          data-testid="theme-dev-switcher"
          aria-label={`Theme (dev control): ${status}`}
        >
          <Palette aria-hidden="true" />
          <span className="truncate text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
            DEV · Theme · {status}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="flex w-80 flex-col gap-3"
      >
        <div>
          <p className="text-sm font-semibold">Circadian theme · dev control</p>
          <p className="text-xs text-muted-foreground">
            Temporary control for trying the theme; not a user setting. Saved
            across restarts.
          </p>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Palette">
          {modes.map(([mode, label]) => (
            <Button
              key={mode}
              size="sm"
              variant={setting.mode === mode ? "default" : "outline"}
              aria-pressed={setting.mode === mode}
              onClick={() => setThemeSetting({ ...setting, mode })}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <Label
              htmlFor={sliderId}
              className="text-xs font-normal text-muted-foreground"
            >
              Time of day{" "}
              <span className="font-mono text-foreground tabular-nums">
                {time(minute)}
              </span>
              {setting.clock !== null && " (override)"}
            </Label>
            {setting.clock !== null && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                onClick={() => setThemeSetting({ ...setting, clock: null })}
              >
                Use clock
              </Button>
            )}
          </div>
          <Input
            id={sliderId}
            type="range"
            min={0}
            max={1440}
            step={5}
            value={Math.round(minute)}
            disabled={setting.mode !== "auto"}
            aria-valuetext={time(minute)}
            onChange={(event) =>
              setThemeSetting({
                ...setting,
                clock: Math.min(1439, Number(event.currentTarget.value)),
              })
            }
            className="h-5 border-0 bg-transparent px-0 shadow-none accent-[var(--primary)] dark:bg-transparent"
          />
          <p className="text-xs text-muted-foreground" aria-live="polite">
            Now: <span className="text-foreground">{status}</span>
          </p>
        </div>
        <div className="flex items-center justify-between text-xs">
          <Label
            htmlFor={waveId}
            className="text-xs font-normal text-muted-foreground"
          >
            Ambient wave
          </Label>
          <Switch
            id={waveId}
            checked={setting.wave}
            onCheckedChange={(wave) => setThemeSetting({ ...setting, wave })}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
