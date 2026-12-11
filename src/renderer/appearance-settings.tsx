import { useId } from "react";
import { Check } from "lucide-react";
import { Card } from "./components/ui/card";
import { Label } from "./components/ui/label";
import { Button, Switch } from "./ui/controls";
import {
  palettes,
  phaseLabels,
  phases,
  type ThemeMode,
} from "./theme/circadian";
import { setThemeSetting, useTheme } from "./theme/controller";

const descriptions: Record<ThemeMode, string> = {
  circadian: "Follows the time of day.",
  aurora: "Cool blue, morning light.",
  zenith: "Calm teal, midday.",
  horizon: "Warm amber, late afternoon.",
  eclipse: "Muted violet, night.",
};
const options: [ThemeMode, string][] = [
  ["circadian", "Circadian"],
  ...phases.map((phase): [ThemeMode, string] => [phase, phaseLabels[phase]]),
];

/** A small preview: the palette's background with its accent and wave, or
 *  the four backgrounds side by side for Circadian. */
function Swatch({ mode }: { mode: ThemeMode }) {
  const box = "h-7 w-11 shrink-0 overflow-hidden rounded-md border";
  if (mode === "circadian")
    return (
      <span aria-hidden="true" className={`${box} flex`}>
        {phases.map((phase) => (
          <span
            key={phase}
            className="flex-1"
            style={{ background: palettes[phase].accent }}
          />
        ))}
      </span>
    );
  const palette = palettes[mode];
  return (
    <span
      aria-hidden="true"
      className={`${box} flex items-end gap-1 p-1.5`}
      style={{ background: palette.background }}
    >
      <span
        className="size-2.5 rounded-full"
        style={{ background: palette.accent }}
      />
      <span
        className="h-1 flex-1 rounded-full"
        style={{ background: palette["wave-color"] }}
      />
    </span>
  );
}

export function AppearanceSettings() {
  const { setting } = useTheme();
  const themeId = useId();
  const waveId = useId();
  return (
    <div className="flex w-full min-w-0 max-w-[760px] flex-col gap-4 justify-self-center">
      <header className="flex min-w-0 flex-col gap-3">
        <h2>Appearance</h2>
        <p className="text-muted-foreground">
          Choose the colours and the ambient wave.
        </p>
      </header>
      <Card
        className="min-w-0 gap-3 p-4"
        role="region"
        aria-labelledby={themeId}
      >
        <h3 id={themeId}>Theme</h3>
        <div
          role="group"
          aria-labelledby={themeId}
          className="grid auto-rows-fr grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2"
        >
          {options.map(([mode, label]) => {
            const selected = setting.mode === mode;
            return (
              <Button
                key={mode}
                variant="outline"
                aria-label={label}
                aria-pressed={selected}
                aria-describedby={`${themeId}-${mode}`}
                onClick={() => setThemeSetting({ ...setting, mode })}
                className="h-auto justify-start gap-3 p-3 text-left whitespace-normal aria-pressed:border-primary aria-pressed:bg-accent"
              >
                <Swatch mode={mode} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span>{label}</span>
                  <span
                    id={`${themeId}-${mode}`}
                    className="text-[12px] font-normal text-muted-foreground"
                  >
                    {descriptions[mode]}
                  </span>
                </span>
                {/* Always laid out so selection never changes the size. */}
                <Check
                  aria-hidden="true"
                  className={selected ? "text-primary" : "invisible"}
                />
              </Button>
            );
          })}
        </div>
      </Card>
      <Card className="min-w-0 flex-row items-center justify-between gap-3 p-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor={waveId}>Ambient wave</Label>
          <p
            id={`${waveId}-help`}
            className="text-[12px] text-muted-foreground"
          >
            Slow lines of light along the bottom of the window. They stay still
            when Reduce Motion is on.
          </p>
        </div>
        <Switch
          id={waveId}
          aria-describedby={`${waveId}-help`}
          checked={setting.wave}
          onCheckedChange={(wave) => setThemeSetting({ ...setting, wave })}
        />
      </Card>
    </div>
  );
}
