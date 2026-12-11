import { useState, type ReactNode } from "react";
import type { RuntimeState } from "../shared/runtimes";
import { Button } from "./components/ui/button";
import { AppearanceSettings } from "./appearance-settings";
import { RuntimeSettings } from "./runtime-settings";

const sections = [
  "Accounts",
  "General",
  "Notifications",
  "Appearance",
  "Storage",
  "About",
];
const ready = new Set(["Accounts", "Appearance", "Notifications"]);

export function SettingsPage({
  state,
  load,
  notifications,
}: {
  notifications: ReactNode;
  state?: RuntimeState;
  load(): Promise<boolean>;
}) {
  const [section, setSection] = useState("Accounts");
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(9rem,11rem)_minmax(0,1fr)] items-start gap-6 overflow-auto px-[clamp(1rem,3vw,2.5rem)] py-6 [@media(max-width:900px)]:grid-cols-1 [@media(max-width:900px)]:gap-4">
      <nav
        aria-label="Settings sections"
        className="flex flex-col gap-[0.35rem] [@media(max-width:900px)]:w-full [@media(max-width:900px)]:flex-row [@media(max-width:900px)]:flex-wrap"
      >
        {sections.map((entry) => (
          <Button
            type="button"
            variant={entry === section ? "outline" : "ghost"}
            key={entry}
            disabled={!ready.has(entry)}
            aria-current={entry === section ? "page" : undefined}
            onClick={() => setSection(entry)}
            className="justify-start"
          >
            {entry}
          </Button>
        ))}
      </nav>
      {section === "Notifications" ? (
        notifications
      ) : section === "Appearance" ? (
        <AppearanceSettings />
      ) : (
        <RuntimeSettings state={state} load={load} />
      )}
    </div>
  );
}
