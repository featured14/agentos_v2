import { OctagonAlert, TriangleAlert } from "lucide-react";
import { cn } from "../lib/utils";
import type { quotaView } from "../../shared/usage";

export type Meter = ReturnType<typeof quotaView>;

export function Severity({ meter }: { meter: Meter }) {
  if (meter.severity === "danger")
    return (
      <OctagonAlert className="size-3 text-destructive" aria-label="Danger" />
    );
  if (meter.severity === "warning")
    return (
      <TriangleAlert className="size-3 text-warning" aria-label="Warning" />
    );
}

export function Track({
  meter,
  vertical = false,
}: {
  meter: Meter;
  vertical?: boolean;
}) {
  const size = `${meter.left}%`;
  return (
    <span
      aria-hidden
      className={cn(
        "relative block overflow-hidden rounded-sm bg-chat-background ring-1 ring-border",
        vertical ? "h-5 w-1.5 shrink-0" : "h-1.5 w-full",
      )}
    >
      <span
        className={cn(
          "absolute bottom-0 left-0",
          vertical ? "w-full" : "h-full",
          meter.severity === "danger"
            ? "bg-destructive"
            : meter.severity === "warning"
              ? "bg-warning"
              : meter.severity === "stale"
                ? "bg-muted-foreground"
                : "bg-success",
        )}
        style={vertical ? { height: size } : { width: size }}
      />
    </span>
  );
}

export function MeterValue({ meter }: { meter: Meter }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 tabular-nums",
        meter.severity === "danger" && "text-destructive",
        meter.severity === "warning" && "text-warning",
        meter.severity === "stale" && "text-muted-foreground",
      )}
    >
      <Severity meter={meter} />
      {meter.text}
    </span>
  );
}
