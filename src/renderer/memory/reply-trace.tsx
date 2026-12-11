import { useEffect, useState } from "react";
import { ArrowRight, Brain, Check, ChevronRight, Wrench } from "lucide-react";
import type { RecallEntry } from "../../shared/memory";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import { Button } from "../ui/controls";
import type { DisplayTurn } from "../chat-state";
import { RecallItems } from "./recall-log";

const chevron =
  "[&>svg:first-child]:transition-transform [&>svg:first-child]:duration-200 [&[data-state=open]>svg:first-child]:rotate-90";
const entry = "flex min-h-[34px] items-center gap-2 px-3 py-1.5 text-xs";

/** Whole seconds since `since`, ticking while `running`. */
function useElapsed(since: number, running: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return Math.max(0, Math.floor((now - since) / 1000));
}

/** The collapsed trace before a reply: what the agent did for this turn.
 *  Recall is one step (collapsed until opened); tool calls follow as their
 *  own entries. While the reply runs it counts the seconds. */
export function ReplyTrace({
  turn,
  recall,
  open,
  setOpen,
  openRecall,
}: {
  turn: DisplayTurn;
  recall?: RecallEntry;
  open: boolean;
  setOpen(open: boolean): void;
  openRecall?: (turnId: string) => void;
}) {
  const injected = recall?.items.filter((item) => item.injected) ?? [];
  const tools = turn.activities;
  const running = turn.state === "streaming";
  const elapsed = useElapsed(turn.sentAt, running);
  if (!recall && !tools.length && !running) return null;
  const parts = [
    recall && `${injected.length} recalled`,
    tools.length &&
      `${tools.length} ${tools.length === 1 ? "tool call" : "tool calls"}`,
    !turn.state &&
      turn.repliedAt > turn.sentAt &&
      `${((turn.repliedAt - turn.sentAt) / 1000).toFixed(1)} s`,
  ].filter(Boolean);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="mb-1.5 w-full max-w-full self-stretch rounded-xl border bg-card"
    >
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={`h-8 w-full justify-start gap-2 rounded-xl px-3 text-xs font-normal ${chevron}`}
        >
          <ChevronRight className="text-muted-foreground" />
          <strong className="font-semibold">Trace</strong>
          <span className="text-muted-foreground tabular-nums">
            {parts.join(" · ")}
          </span>
          {running && (
            <span
              data-elapsed={elapsed}
              className="ml-auto text-muted-foreground tabular-nums"
            >
              Running · {elapsed} s
            </span>
          )}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <ul
          aria-label="Steps for this reply"
          className="flex flex-col border-t"
        >
          {recall && (
            <li>
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={`h-auto min-h-[34px] w-full justify-start gap-2 rounded-none px-3 text-xs font-normal ${chevron}`}
                  >
                    <ChevronRight className="text-muted-foreground" />
                    <Brain className="text-primary" />
                    <strong className="font-semibold text-primary">
                      Recall
                    </strong>
                    <span className="text-muted-foreground">
                      {injected.length} found
                      {recall.timedOut ? " · semantic timeout" : ""}
                    </span>
                    <span className="ml-auto text-muted-foreground tabular-nums">
                      {recall.skipped ? "Skipped" : "Done"} · {recall.latency}{" "}
                      ms
                    </span>
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-2 px-3 pb-3">
                  <div>
                    <p className="text-[11px] text-muted-foreground">
                      Searched for
                    </p>
                    <p className="text-xs [overflow-wrap:anywhere]">
                      {recall.query}
                    </p>
                  </div>
                  {injected.length ? (
                    <RecallItems items={injected} />
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Nothing met the evidence threshold.
                    </p>
                  )}
                  {openRecall && (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto w-fit px-0 text-xs"
                      onClick={() => openRecall(turn.turnId)}
                    >
                      Open full recall log <ArrowRight />
                    </Button>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </li>
          )}
          {tools.map(({ id, kind, phase }) => (
            <li key={id} className={`${entry} border-t`}>
              {phase === "completed" ? (
                <Check
                  className="size-4 shrink-0 text-success"
                  aria-hidden="true"
                />
              ) : (
                <Wrench
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {kind}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {phase === "completed"
                  ? "Done"
                  : turn.state === "streaming"
                    ? "Running"
                    : "Not completed"}
              </span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
