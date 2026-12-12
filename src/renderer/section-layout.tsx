import type { ReactNode } from "react";
import { Button } from "./components/ui/button";

export function SectionLayout<Section extends string>({
  label,
  sections,
  section,
  onSelect,
  enabled,
  children,
}: {
  label: string;
  sections: readonly Section[];
  section: Section;
  onSelect(section: Section): void;
  enabled?: ReadonlySet<Section>;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(9rem,11rem)_minmax(0,1fr)] items-start gap-6 overflow-auto px-[clamp(1rem,3vw,2.5rem)] py-6 [@media(max-width:900px)]:grid-cols-1 [@media(max-width:900px)]:gap-4">
      <nav
        aria-label={label}
        className="flex flex-col gap-[0.35rem] [@media(max-width:900px)]:w-full [@media(max-width:900px)]:flex-row [@media(max-width:900px)]:flex-wrap"
      >
        {sections.map((entry) => (
          <Button
            type="button"
            variant={entry === section ? "outline" : "ghost"}
            key={entry}
            disabled={enabled && !enabled.has(entry)}
            aria-current={entry === section ? "page" : undefined}
            onClick={() => onSelect(entry)}
            className="justify-start"
          >
            {entry}
          </Button>
        ))}
      </nav>
      {children}
    </div>
  );
}
