import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { memoryKinds, type MemoryAgentSummary } from "../../shared/memory";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { Button } from "../ui/controls";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { agentColour } from "../ui/feedback";
import { cn } from "../lib/utils";
import { kindLabel, scopeLabel, type LibraryFilter } from "./format";

export function Dot({
  color,
  className,
}: {
  color?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full bg-muted-foreground",
        className,
      )}
      style={color ? { backgroundColor: agentColour(color) } : undefined}
    />
  );
}

export function Tag({
  children,
  tone = "outline",
}: {
  children: ReactNode;
  tone?: "outline" | "solid" | "warn";
}) {
  return (
    <Badge
      variant={tone === "solid" ? "secondary" : "outline"}
      className={cn(
        "rounded-md",
        tone === "warn" && "border-warning/50 text-warning",
      )}
    >
      {children}
    </Badge>
  );
}

export function Picker({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange(value: string): void;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className={cn("min-w-0", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Search plus scope, kind and status filters. */
export function FilterBar({
  filter,
  setFilter,
  scopes,
}: {
  filter: LibraryFilter;
  setFilter(next: LibraryFilter): void;
  scopes: string[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[200px] flex-1">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4! -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Search memories"
          placeholder="Search memories…"
          className="pl-8"
          value={filter.query}
          onChange={(event) =>
            setFilter({ ...filter, query: event.target.value })
          }
        />
      </div>
      <Picker
        label="Scope"
        value={filter.scope}
        onChange={(scope) => setFilter({ ...filter, scope })}
        options={[
          { value: "all", label: "All scopes" },
          ...scopes.map((scope) => ({
            value: scope,
            label: scopeLabel(scope),
          })),
        ]}
      />
      <Picker
        label="Kind"
        value={filter.kind}
        onChange={(kind) => setFilter({ ...filter, kind })}
        options={[
          { value: "all", label: "All kinds" },
          ...memoryKinds.map((kind) => ({
            value: kind,
            label: kindLabel(kind),
          })),
        ]}
      />
      <Picker
        label="Status"
        value={filter.status}
        onChange={(status) =>
          setFilter({ ...filter, status: status as LibraryFilter["status"] })
        }
        options={[
          { value: "active", label: "Active" },
          { value: "pending", label: "Waiting for approval" },
          { value: "obsolete", label: "Obsolete" },
          { value: "any", label: "Any status" },
        ]}
      />
    </div>
  );
}

/** Agent filter chips for the global page. */
export function AgentChips({
  agents,
  value,
  onChange,
}: {
  agents: MemoryAgentSummary[];
  value: string;
  onChange(value: string): void;
}) {
  const chips = [
    { id: "all", name: "All agents" },
    ...agents,
    { id: "shared", name: "Shared", color: "#9ad6a9" },
  ];
  return (
    <div
      role="group"
      aria-label="Filter by agent"
      className="flex flex-wrap gap-2"
    >
      {chips.map((chip) => (
        <Button
          key={chip.id}
          size="sm"
          variant={value === chip.id ? "secondary" : "outline"}
          aria-pressed={value === chip.id}
          onClick={() => onChange(chip.id)}
        >
          {"color" in chip && <Dot color={chip.color} />}
          {chip.name}
        </Button>
      ))}
    </div>
  );
}

export function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <strong className="text-2xl font-semibold tracking-tight">{value}</strong>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </div>
  );
}

export function Empty({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-xl border border-dashed px-6 py-10 text-center">
      <h3 className="text-base">{title}</h3>
      <p className="max-w-md text-sm text-muted-foreground">{children}</p>
    </div>
  );
}
