import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import {
  defaultSounds,
  soundId,
  type SoundSettings,
} from "../shared/notifications";
import { Card } from "./components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";
import { Button, Field, Switch } from "./ui/controls";
import { playSound, soundLabels } from "./sound-catalogue";

const rows = [
  ["Notification sound", "notificationSound", "notificationEnabled"],
  ["New message sound", "messageSound", "messageEnabled"],
] as const;

export function SoundsSettings() {
  const [settings, setSettings] = useState<SoundSettings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void window.shell.inbox({ kind: "sounds" }).then(
      (result) => {
        if (active) setSettings(result);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function save(patch: Partial<SoundSettings>) {
    setSaving(true);
    setError(false);
    try {
      setSettings(
        await window.shell.inbox({ kind: "setSounds", settings: patch }),
      );
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="sounds-heading"
      className="flex min-w-0 max-w-xl flex-col gap-4"
    >
      <h2 id="sounds-heading" className="text-lg font-semibold">
        Sounds
      </h2>
      <Card className="gap-0 px-4 py-0 sm:px-5">
        {rows.map(([label, choice, enabled]) => {
          const sound = (settings ?? defaultSounds)[choice];
          return (
            <div
              key={choice}
              className="flex flex-col gap-4 py-4 [&+&]:border-t"
            >
              <Field label={label}>
                {(id) => (
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={sound}
                      disabled={!settings || saving}
                      onValueChange={(value) =>
                        void save({ [choice]: soundId.parse(value) })
                      }
                    >
                      <SelectTrigger id={id} className="w-full max-w-56">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {soundId.options.map((value) => (
                          <SelectItem key={value} value={value}>
                            {soundLabels[value]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      variant="outline"
                      aria-label={`Play ${label.toLowerCase()}`}
                      disabled={!settings || saving}
                      onClick={() => void playSound(sound)}
                    >
                      <Play aria-hidden="true" />
                      Play
                    </Button>
                  </div>
                )}
              </Field>
              <Field label={`Enable ${label.toLowerCase()}`} inline>
                {(id) => (
                  <Switch
                    id={id}
                    checked={(settings ?? defaultSounds)[enabled]}
                    disabled={!settings || saving}
                    onCheckedChange={(checked) =>
                      void save({ [enabled]: checked })
                    }
                  />
                )}
              </Field>
            </div>
          );
        })}
      </Card>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {settings
            ? "Could not save sound settings."
            : "Could not load sound settings."}
        </p>
      )}
    </section>
  );
}
