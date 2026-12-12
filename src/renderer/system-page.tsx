import type { ReactNode } from "react";
import { SectionLayout } from "./section-layout";

const sections = ["Updates", "Usage"] as const;
export type SystemSection = (typeof sections)[number];

export function SystemPage({
  section,
  onSelect,
  actions,
  updates,
  usage,
}: {
  section: SystemSection;
  onSelect(section: SystemSection): void;
  actions?: ReactNode;
  updates: string;
  usage: ReactNode;
}) {
  return (
    <>
      <header className="flex min-h-[70px] shrink-0 flex-wrap items-center justify-between gap-3 border-b px-8 py-3 max-[900px]:px-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1>System</h1>
          <p className="small muted">Runtimes, processes and health</p>
        </div>
        {actions}
      </header>
      <SectionLayout
        label="System sections"
        sections={sections}
        section={section}
        onSelect={onSelect}
      >
        {section === "Updates" ? (
          <section
            aria-label="Updates"
            className="flex flex-col gap-2 rounded-lg border bg-card p-5"
          >
            <h2 className="text-lg font-semibold">Updates</h2>
            <p className="text-sm text-muted-foreground">{updates}</p>
          </section>
        ) : (
          usage
        )}
      </SectionLayout>
    </>
  );
}
