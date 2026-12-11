import { compactThreshold, type ContextUsage } from "../shared/chat";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
import { cn } from "./lib/utils";

const tokens = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** How full the chat's native context is: a small ring and percentage in
 *  the chat bar, with the token counts in its tooltip. */
export function ContextMeter({ usage }: { usage: ContextUsage }) {
  const share = Math.min(1, usage.tokens / usage.window);
  const percent = Math.round(share * 100);
  const near = share >= compactThreshold - 0.15;
  const radius = 5;
  const circumference = 2 * Math.PI * radius;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${percent}% of the context used`}
          tabIndex={0}
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-md px-1.5 text-xs tabular-nums text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
            near && "text-warning",
          )}
        >
          <svg viewBox="0 0 14 14" className="size-3.5 -rotate-90" aria-hidden>
            <circle
              cx="7"
              cy="7"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.25}
              strokeWidth="2"
            />
            <circle
              cx="7"
              cy="7"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - share)}
            />
          </svg>
          {percent}%
        </span>
      </TooltipTrigger>
      <TooltipContent>
        Context: {tokens.format(usage.tokens)} of {tokens.format(usage.window)}{" "}
        tokens. The chat compacts itself at {Math.round(compactThreshold * 100)}
        %.
      </TooltipContent>
    </Tooltip>
  );
}
