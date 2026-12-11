import type { ReactNode } from "react";
import {
  AlarmClock,
  Ban,
  Bell,
  CircleCheck,
  CircleSlash,
  Link,
  LoaderCircle,
  MoonStar,
  TriangleAlert,
  X,
} from "lucide-react";
import { Badge } from "../components/ui/badge";
import { cn } from "../lib/utils";
import type { RunOutcome, ScheduleItem } from "../../shared/schedule";
import { outcomes } from "./format";

const toneClass = {
  ok: "text-success",
  warn: "text-warning",
  bad: "text-destructive",
  accent: "text-primary",
  "": "text-muted-foreground",
} as const;

/** A small outlined badge; the icon and word carry the meaning, the colour
 *  only repeats it. */
export function ToneBadge({
  tone = "",
  children,
  className,
}: {
  tone?: keyof typeof toneClass;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn(toneClass[tone], className)}>
      {children}
    </Badge>
  );
}

/** Bell for a reminder, alarm clock for a wake-up, link for a chain. */
export function KindIcon({
  item,
  className,
}: {
  item: Pick<ScheduleItem, "action"> & { chain: unknown };
  className?: string;
}) {
  const Icon = item.chain ? Link : item.action === "wake" ? AlarmClock : Bell;
  return <Icon aria-hidden="true" className={cn("size-4", className)} />;
}

const outcomeIcons: Record<RunOutcome, typeof Bell> = {
  pending: AlarmClock,
  running: LoaderCircle,
  delivered: CircleCheck,
  finished: CircleCheck,
  quiet: MoonStar,
  skipped: CircleSlash,
  failed: TriangleAlert,
  cancelled: X,
  stopped: Ban,
};

export function OutcomeBadge({
  outcome,
  reason,
}: {
  outcome: RunOutcome;
  reason?: string | null;
}) {
  // A wake-up the user stopped is not a failure.
  const stopped = outcome === "failed" && reason === "stopped";
  const { label, tone } = stopped
    ? { label: "Stopped", tone: "" as const }
    : outcomes[outcome];
  const Icon = stopped ? X : outcomeIcons[outcome];
  return (
    <ToneBadge tone={tone}>
      <Icon
        aria-hidden="true"
        className={outcome === "running" ? "motion-safe:animate-spin" : ""}
      />
      {label}
    </ToneBadge>
  );
}
