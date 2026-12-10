import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronRight,
  LoaderCircle,
  Paperclip,
  PlugZap,
  Send,
  Square,
  TriangleAlert,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { markdownStyles, SafeMarkdown } from "./safe-markdown";
import type { ChatAgent } from "../shared/shell";
import { Button } from "./components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./components/ui/collapsible";
import type { DisplayTurn } from "./chat-state";
import {
  Fold,
  instant,
  layer,
  Presence,
  rise,
  Reveal,
  stack,
  transition,
  useReduceMotion,
} from "./lib/motion";
import { cn } from "./lib/utils";
import { Textarea } from "./components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
import { Avatar, Notice } from "./ui/feedback";
import type { useChat } from "./use-chat";

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
});
const date = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const bubble =
  "w-fit max-w-full rounded-xl border bg-card px-3.5 py-[11px] text-sm leading-[21px] [overflow-wrap:anywhere]";

function Stamp({ name, at }: { name: string; at: number }) {
  const instant = new Date(at);
  return (
    <div className="mx-0.5 mb-[5px] flex items-baseline gap-2 text-xs text-muted-foreground">
      <strong className="min-w-0 font-semibold text-foreground [overflow-wrap:anywhere]">
        {name}
      </strong>
      <Tooltip>
        <TooltipTrigger asChild>
          <time
            dateTime={instant.toISOString()}
            tabIndex={-1}
            aria-label={instant.toLocaleString()}
            className="shrink-0"
          >
            {clock.format(at)}
          </time>
        </TooltipTrigger>
        <TooltipContent>{instant.toLocaleString()}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** Animates its height to follow the content, so a streaming reply grows
 *  smoothly and the transcript below it glides instead of jumping. */
function Grow({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | "auto">("auto");
  const reduce = useReduceMotion();
  useLayoutEffect(() => {
    const element = inner.current!;
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <motion.div
      className="max-w-full overflow-hidden"
      initial={false}
      animate={{ height }}
      transition={reduce ? instant : transition}
    >
      <div ref={inner}>{children}</div>
    </motion.div>
  );
}

const ChatTurn = memo(function ChatTurn({
  turn,
  newDay,
  name,
  color,
  retryDisabled,
  retry,
}: {
  turn: DisplayTurn;
  newDay: boolean;
  name: string;
  color: ChatAgent["color"];
  retryDisabled: boolean;
  retry: (turn: DisplayTurn) => void;
}) {
  return (
    <motion.div
      className="flex flex-col gap-[18px]"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
    >
      {newDay && (
        <div className="mb-1.5 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          {date.format(turn.sentAt)}
        </div>
      )}
      <article
        aria-label="Message from you"
        className="flex min-w-0 flex-col items-end pl-[60px]"
      >
        <Stamp name="You" at={turn.sentAt} />
        <div
          className={`${bubble} whitespace-pre-wrap bg-[color-mix(in_srgb,var(--secondary)_92%,var(--primary))]`}
        >
          {turn.prompt}
        </div>
      </article>
      <article
        aria-label={`Reply from ${name}`}
        className="flex min-w-0 gap-2.5 pr-4"
      >
        <div className="mt-[23px]">
          <Avatar color={color} mini />
        </div>
        <div className="flex min-w-0 max-w-full flex-col items-start">
          <Stamp name={name} at={turn.repliedAt} />
          {turn.text && (
            <Grow>
              <div className={`${bubble} ${markdownStyles}`}>
                <SafeMarkdown>{turn.text}</SafeMarkdown>
              </div>
            </Grow>
          )}
          {!!turn.activities.length && (
            <Collapsible className="mt-1.5 max-w-full self-stretch">
              <CollapsibleTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-xs text-muted-foreground [&>svg]:transition-transform [&>svg]:duration-200 [&[data-state=open]>svg]:rotate-90"
                >
                  <ChevronRight /> {turn.activities.length}{" "}
                  {turn.activities.length === 1 ? "action" : "actions"}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
                <ul className="mt-1 rounded-xl border bg-card p-1">
                  {turn.activities.map(({ id, kind, phase }) => (
                    <li
                      key={id}
                      className="flex min-h-[34px] items-center gap-2 rounded-md px-[7px] py-1 text-xs"
                    >
                      {phase === "completed" ? (
                        <Check
                          className="size-4 shrink-0 text-success"
                          aria-hidden="true"
                        />
                      ) : (
                        <span
                          className="size-2 shrink-0 rounded-full bg-primary"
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
          )}
          <Reveal show={turn.state === "streaming"}>
            <p
              role="status"
              className="mt-1 flex items-center gap-2 text-xs text-muted-foreground"
            >
              <LoaderCircle className="size-3 motion-safe:animate-spin" />{" "}
              Writing…
            </p>
          </Reveal>
          <Reveal show={turn.state === "interrupted"}>
            <p role="status" className="mt-1 text-xs text-muted-foreground">
              Reply stopped.
            </p>
          </Reveal>
          <Reveal show={turn.state === "failed"}>
            <div className="mt-1.5">
              <Notice icon={<TriangleAlert />} tone="fail" alert>
                <p className="font-semibold">Reply failed</p>
                <p>{turn.error}</p>
                <Button
                  className="mt-2"
                  size="sm"
                  variant="outline"
                  disabled={retryDisabled}
                  onClick={() => retry(turn)}
                >
                  Retry
                </Button>
              </Notice>
            </div>
          </Reveal>
        </div>
      </article>
    </motion.div>
  );
});

export function ChatPanel({
  agent,
  chat,
  openSettings,
}: {
  agent: ChatAgent;
  chat: ReturnType<typeof useChat>;
  openSettings: () => void;
}) {
  const { turns, history, draft, unavailable } = chat;
  const active = turns.find((turn) => turn.state === "streaming");
  const viewport = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const attach = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const [files, setFiles] = useState<string[]>([]);
  const [stopError, setStopError] = useState(false);
  const [stopping, setStopping] = useState(false);

  useLayoutEffect(() => {
    const node = viewport.current;
    if (node && stick.current) node.scrollTop = node.scrollHeight;
  }, [turns, unavailable, draft, files]);
  // Animated heights keep growing after a render: stay pinned to the bottom
  // while they do, so the scroll follows them smoothly.
  const transcript = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = viewport.current!;
    const observer = new ResizeObserver(() => {
      if (stick.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(transcript.current!);
    return () => observer.disconnect();
  }, []);

  const send = useRef(chat.send);
  useLayoutEffect(() => {
    send.current = chat.send;
  }, [chat.send]);
  const retry = useCallback((turn: DisplayTurn) => {
    stick.current = true;
    void send.current(turn);
    composer.current?.focus();
  }, []);

  async function stop() {
    if (!active || stopping) return;
    setStopError(false);
    setStopping(true);
    try {
      await chat.stop(active.turnId);
      composer.current?.focus();
    } catch {
      setStopError(true);
    } finally {
      setStopping(false);
    }
  }

  return (
    <section
      aria-label={`Conversation with ${agent.name}`}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]"
        tabIndex={0}
        role="region"
        aria-label="Conversation transcript"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          stick.current = scrollHeight - scrollTop - clientHeight < 36;
        }}
      >
        <div
          ref={transcript}
          className={cn(
            stack,
            "mx-auto min-h-full max-w-[680px] px-5 pt-6 pb-3",
          )}
        >
          <AnimatePresence initial={false}>
            {history === "loading" ? (
              <motion.p
                key="loading"
                className={cn("m-auto text-sm text-muted-foreground", layer)}
                role="status"
                {...rise}
              >
                Loading conversation…
              </motion.p>
            ) : history === "error" ? null : !turns.length ? (
              <Presence
                key="empty"
                className={cn(
                  "m-auto flex flex-col items-center px-2.5 text-center",
                  layer,
                )}
                {...rise}
              >
                <Avatar large color={agent.color} />
                <h2 className="mt-3 mb-1 text-base font-semibold">
                  No messages yet
                </h2>
                <p className="text-[13px] text-muted-foreground">
                  Send a message to {agent.name} to start the conversation.
                </p>
              </Presence>
            ) : (
              <Presence
                key="turns"
                className={cn("mt-auto flex flex-col gap-[18px]", layer)}
                {...rise}
              >
                {/* Turns already there when the list appears don't animate;
                  each new one fades up. */}
                <AnimatePresence initial={false}>
                  {turns.map((turn, index) => {
                    const previous = turns[index - 1];
                    const newDay =
                      !previous ||
                      new Date(previous.sentAt).toDateString() !==
                        new Date(turn.sentAt).toDateString();
                    return (
                      <ChatTurn
                        key={turn.turnId}
                        turn={turn}
                        newDay={newDay}
                        name={agent.name}
                        color={agent.color}
                        retryDisabled={
                          turn.state === "failed" && (!!active || !!unavailable)
                        }
                        retry={retry}
                      />
                    );
                  })}
                </AnimatePresence>
              </Presence>
            )}
          </AnimatePresence>
        </div>
      </div>
      <form
        className="mx-auto w-full max-w-[680px] shrink-0 px-5 pb-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (active || unavailable || history !== "ready" || !draft.trim())
            return;
          stick.current = true;
          setStopError(false);
          void chat.send();
          composer.current?.focus();
        }}
      >
        <AnimatePresence initial={false}>
          {unavailable && (
            <Fold key="unavailable" className="pb-2.5">
              <Notice icon={<PlugZap />} tone="warning" alert>
                <p className="font-semibold">
                  {unavailable.code === "runtime-disconnected"
                    ? "Runtime disconnected"
                    : unavailable.code === "sandbox-unavailable"
                      ? "Live chat isn't enabled yet"
                      : "Chat unavailable"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {unavailable.message} Your draft is safe.
                </p>
                {unavailable.code === "runtime-disconnected" && (
                  <Button
                    className="mt-2"
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={openSettings}
                  >
                    Open runtime settings
                  </Button>
                )}
              </Notice>
            </Fold>
          )}
        </AnimatePresence>
        <Reveal show={history === "error"}>
          <div className="mb-2.5">
            <Notice icon={<TriangleAlert />} tone="fail" alert>
              Conversation history is unavailable. Reopen this agent to try
              again.
            </Notice>
          </div>
        </Reveal>
        <Reveal show={stopError}>
          <p role="alert" className="mb-2 text-sm text-destructive">
            Could not stop the reply. Try again.
          </p>
        </Reveal>
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--input)_79%,var(--muted-foreground))] bg-card p-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
          <Textarea
            ref={composer}
            rows={2}
            maxLength={65536}
            value={draft}
            aria-label={`Message ${agent.name}`}
            placeholder={`Message ${agent.name}…`}
            className="max-h-[136px] min-h-[52px] resize-none border-0 px-1.5 py-1 text-sm leading-[21px] shadow-none focus-visible:ring-0 dark:bg-transparent"
            onChange={(event) => chat.draftChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
          />
          {files.length > 0 && (
            <div className="flex flex-wrap gap-1 px-1 text-xs">
              {files.map((name, index) => (
                <span
                  key={index}
                  className="flex max-w-full items-center gap-1 rounded-md border bg-secondary pl-2"
                >
                  <span className="truncate">{name} (preview only)</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-6"
                    aria-label={`Remove ${name}`}
                    onClick={() =>
                      setFiles(files.filter((_, i) => i !== index))
                    }
                  >
                    <X />
                  </Button>
                </span>
              ))}
            </div>
          )}
          <div className="mt-1 flex items-center justify-between gap-2">
            <input
              ref={attach}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                setFiles([
                  ...files,
                  ...Array.from(
                    event.currentTarget.files ?? [],
                    ({ name }) => name,
                  ),
                ]);
                event.currentTarget.value = "";
              }}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label="Attach files"
                  disabled={!!unavailable}
                  onClick={() => attach.current?.click()}
                >
                  <Paperclip />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Preview files only. Sending attachments is not available.
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type={active ? "button" : "submit"}
                  size="icon-lg"
                  className="size-10 rounded-full disabled:border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100"
                  aria-label={active ? "Stop reply" : "Send message"}
                  disabled={
                    active
                      ? stopping
                      : !!unavailable || history !== "ready" || !draft.trim()
                  }
                  onClick={active ? () => void stop() : undefined}
                >
                  {active ? (
                    <Square className="size-3.5 fill-current" />
                  ) : (
                    <Send />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {active ? "Stop reply" : "Send message"}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </form>
    </section>
  );
}
