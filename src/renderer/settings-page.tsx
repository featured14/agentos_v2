import { useState } from "react";
import type { RuntimeState } from "../shared/runtimes";
import { AppearanceSettings } from "./appearance-settings";
import { SoundsSettings } from "./sounds-settings";
import { RuntimeSettings } from "./runtime-settings";
import { SectionLayout } from "./section-layout";

const sections = [
  "Accounts",
  "General",
  "Sounds",
  "Appearance",
  "Storage",
  "About",
];
const ready = new Set(["Accounts", "Appearance", "Sounds"]);

export function SettingsPage({
  state,
  load,
}: {
  state?: RuntimeState;
  load(): Promise<boolean>;
}) {
  const [section, setSection] = useState("Accounts");
  return (
    <SectionLayout
      label="Settings sections"
      sections={sections}
      section={section}
      onSelect={setSection}
      enabled={ready}
    >
      {section === "Sounds" ? (
        <SoundsSettings />
      ) : section === "Appearance" ? (
        <AppearanceSettings />
      ) : (
        <RuntimeSettings state={state} load={load} />
      )}
    </SectionLayout>
  );
}
