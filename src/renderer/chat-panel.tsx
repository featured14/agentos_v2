import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react";
import {
  FoldVertical,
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
import type { RecallEntry, ShareReview } from "../shared/memory";
import { Button } from "./components/ui/button";
import type { DisplayTurn } from "./chat-state";
import { useMemoryActivity } from "./memory/api";
import { ReplyTrace } from "./memory/reply-trace";
import { ShareReviewCard } from "./memory/share-review";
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
import { ChatEmojiInput } from "./chat-emoji-input";
import { replaceShortcodes } from "./emoji/shortcodes";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
import { AgentAvatar, Notice } from "./ui/feedback";
import { useAgentAvatar } from "./avatar-asset";
import { useAgentProcess, useChat } from "./use-chat";
import type { ScheduleMark } from "../shared/schedule";
import { MarksAfter, SetChip, WakeDivider } from "./schedule/chat-marks";

import type { ChatStore } from "./chat-store";

type WakeMark = Extract<ScheduleMark, { kind: "wake" }>;
type SetMark = Extract<ScheduleMark, { kind: "set" }>;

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
  "w-fit max-w-full rounded-xl border bg-card px-3.5 py-[11px] font-read text-sm leading-[21px] [overflow-wrap:anywhere]";

/** Where the chat was compacted: earlier messages stay, the agent goes on
 *  from its continuation note. */
function CompactedDivider({ at }: { at: number }) {
  const instant = new Date(at);
  return (
    <motion.div
      role="separator"
      aria-label={`Conversation compacted at ${clock.format(at)}`}
      className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <FoldVertical aria-hidden="true" className="size-3.5" />
      <span>
        Conversation compacted ·{" "}
        <time
          dateTime={instant.toISOString()}
          title={instant.toLocaleString()}
          className="tabular-nums"
        >
          {clock.format(at)}
        </time>
      </span>
    </motion.div>
  );
}

function Stamp({ name, at }: { name: string; at: number }) {
  const instant = new Date(at);
  return (
    <div className="mx-0.5 mb-[5px] flex items-baseline gap-2 text-xs text-muted-foreground">
      <strong className="min-w-0 text-[13px] font-semibold text-foreground [overflow-wrap:anywhere]">
        {name}
      </strong>
      <Tooltip>
        <TooltipTrigger asChild>
          <time
            dateTime={instant.toISOString()}
            tabIndex={-1}
            aria-label={instant.toLocaleString()}
            className="shrink-0 tabular-nums"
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
  avatar,
  retryDisabled,
  retry,
  recall,
  traceOpen,
  toggleTrace,
  openRecall,
  reviews,
  wake,
  chips,
  openSchedule,
}: {
  turn: DisplayTurn;
  newDay: boolean;
  name: string;
  color: ChatAgent["color"];
  avatar?: string;
  retryDisabled: boolean;
  retry: (turn: DisplayTurn) => void;
  recall?: RecallEntry;
  traceOpen: boolean;
  toggleTrace: (turnId: string, open: boolean) => void;
  openRecall?: (turnId: string) => void;
  /** Memories this turn asked to share, with the user's decisions. */
  reviews?: ShareReview[];
  /** A scheduled wake-up: its marker shows instead of a message. */
  wake?: WakeMark;
  /** Schedules this turn's reply set. */
  chips?: SetMark[];
  openSchedule?: (scheduleId: string) => void;
}) {
  // A wake-up the agent had nothing to report on.
  const quiet = !!wake && turn.text.trim() === "NO_REPLY";
  return (
    <motion.div
      className="flex flex-col gap-[18px]"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
    >
      {newDay && (
        <div className="mb-1.5 flex items-center gap-3 text-xs text-muted-foreground tabular-nums before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
          {date.format(turn.sentAt)}
        </div>
      )}
      {wake ? (
        <WakeDivider mark={wake} />
      ) : (
        <article
          aria-label="Message from you"
          className="flex min-w-0 flex-col items-end pl-[60px]"
        >
          <Stamp name="You" at={turn.sentAt} />
          <div
            className={`${bubble} whitespace-pre-wrap bg-[color-mix(in_srgb,var(--secondary)_92%,var(--primary))]`}
          >
            {replaceShortcodes(turn.prompt)}
          </div>
        </article>
      )}
      <article
        aria-label={`Reply from ${name}`}
        data-turn-id={turn.turnId}
        tabIndex={-1}
        className="flex min-w-0 gap-2.5 pr-4 outline-none"
      >
        <div className="mt-[23px]">
          <AgentAvatar
            name={name}
            color={color}
            src={avatar}
            icon
            className="size-7"
          />
        </div>
        <div className="flex min-w-0 max-w-full flex-col items-start">
          <Stamp name={name} at={turn.repliedAt} />
          <ReplyTrace
            turn={turn}
            recall={recall}
            open={traceOpen}
            setOpen={(open) => toggleTrace(turn.turnId, open)}
            openRecall={openRecall}
          />
          {quiet ? (
            <p className="text-xs text-muted-foreground italic">
              Nothing to report.
            </p>
          ) : (
            turn.text && (
              <Grow>
                <div className={`${bubble} ${markdownStyles}`}>
                  <SafeMarkdown emoji>{turn.text}</SafeMarkdown>
                </div>
              </Grow>
            )
          )}
          {chips?.map((chip) => (
            <SetChip key={chip.id} mark={chip} openSchedule={openSchedule} />
          ))}
          {reviews?.map((review) => (
            <div
              key={review.id}
              data-review-id={review.id}
              tabIndex={-1}
              className="mt-2 w-full"
            >
              <ShareReviewCard review={review} />
            </div>
          ))}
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
                {wake ? (
                  // A wake-up is not the user's message: it runs again from
                  // its schedule (Run now), never as a retried user turn.
                  openSchedule && (
                    <Button
                      className="mt-2"
                      size="sm"
                      variant="outline"
                      onClick={() => openSchedule(wake.scheduleId)}
                    >
                      Open schedule
                    </Button>
                  )
                ) : (
                  <Button
                    className="mt-2"
                    size="sm"
                    variant="outline"
                    disabled={retryDisabled}
                    onClick={() => retry(turn)}
                  >
                    Retry
                  </Button>
                )}
              </Notice>
            </div>
          </Reveal>
        </div>
      </article>
    </motion.div>
  );
});

/** Contains the streaming subscription, including the chat header's context
 * meter and compact action, below the shell and the agent's other panels. */
export function ChatSession({
  store,
  chatId,
  header,
  ...props
}: Omit<ComponentProps<typeof ChatPanel>, "chat" | "header"> & {
  store: ChatStore;
  chatId?: string;
  header(chat: ReturnType<typeof useChat>): ReactNode;
}) {
  const chat = useChat(store, props.agent.id, chatId);
  return <ChatPanel {...props} chat={chat} header={header(chat)} />;
}

export function ChatPanel({
  agent,
  chat,
  openSettings,
  openRecall,
  reveal,
  revealed,
  header,
  locked,
  openSchedule,
  notification,
  notificationLocated,
  notificationUnavailable,
}: {
  agent: ChatAgent;
  chat: ReturnType<typeof useChat>;
  /** Opens a schedule in the agent's Schedule tab. */
  openSchedule?: (scheduleId: string) => void;
  /** Shown above the transcript: the chat's project and actions. */
  header?: ReactNode;
  /** Shown instead of the composer, e.g. for a chat of an archived project. */
  locked?: ReactNode;
  openSettings: () => void;
  /** Opens the agent's recall log at this turn. */
  openRecall?: (turnId: string) => void;
  /** A reply to scroll to with its trace open, e.g. from the recall log. */
  reveal?: { turnId: string; nonce: number; reviewId?: string };
  notification?: { id: number; runId: string };
  notificationLocated?(id: number): void;
  notificationUnavailable?(id: number): void;
  /** Called once the reply is on screen, so it isn't revealed again. */
  revealed?: () => void;
}) {
  const {
    turns,
    history,
    draft,
    unavailable,
    before,
    older,
    compactions,
    compacting,
    compactError,
    schedule,
  } = chat;
  // The scheduler's marks: wake-up markers and chips by turn, and cards
  // and notices after the turn they followed (null: before the first).
  const marks = useMemo(() => {
    const wakes = new Map<string, WakeMark>();
    const chips = new Map<string, SetMark[]>();
    type Placed = Extract<ScheduleMark, { kind: "reminder" | "notice" }>;
    const after = new Map<string | null, Placed[]>();
    for (const mark of schedule) {
      if (mark.kind === "wake") wakes.set(mark.turnId, mark);
      else if (mark.kind === "set")
        chips.set(mark.turnId, [...(chips.get(mark.turnId) ?? []), mark]);
      else after.set(mark.after, [...(after.get(mark.after) ?? []), mark]);
    }
    for (const list of after.values()) list.sort((a, b) => a.at - b.at);
    return { wakes, chips, after };
  }, [schedule]);
  const head = before === null ? (marks.after.get(null) ?? []) : [];
  const avatar = useAgentAvatar(agent);
  const agentProcess = useAgentProcess(agent.id);
  const stopped = agentProcess.stopped;
  // Offline with no automatic restart left: only a manual restart helps.
  const halted = stopped?.state === "offline" && !stopped.restarting;
  // Recall entries per turn, for the traces, looked up by exact turn in
  // batches the IPC accepts. Reloaded after engine activity and when a turn
  // starts or ends: the host logs a turn's recall once the runtime starts it.
  const { version } = useMemoryActivity();
  const phases = turns
    .map((turn) => `${turn.turnId}:${turn.state ?? "done"}:${turn.repliedAt}`)
    .join();
  const [recallByTurn, setRecallByTurn] = useState<
    ReadonlyMap<string, RecallEntry>
  >(new Map());
  const [reviewsByTurn, setReviewsByTurn] = useState<
    ReadonlyMap<string, ShareReview[]>
  >(new Map());
  useEffect(() => {
    const ids = phases
      ? phases.split(",").map((key) => key.split(":")[0]!)
      : [];
    let live = true;
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += 2000)
      batches.push(ids.slice(i, i + 2000));
    Promise.all(
      batches.map((turnIds) =>
        window.shell.memoryView({
          kind: "recalls",
          agentId: agent.id,
          turnIds,
        }),
      ),
    ).then(
      (results) => {
        if (live)
          setRecallByTurn(
            new Map(results.flat().map((entry) => [entry.turnId, entry])),
          );
      },
      () => undefined,
    );
    // Share requests the agent made in these turns: the approval cards.
    Promise.all(
      batches.map((turnIds) =>
        window.shell.memoryView({
          kind: "reviews",
          agentId: agent.id,
          turnIds,
        }),
      ),
    ).then(
      (results) => {
        if (!live) return;
        const byTurn = new Map<string, ShareReview[]>();
        for (const review of results.flat())
          if (review.turnId)
            byTurn.set(review.turnId, [
              ...(byTurn.get(review.turnId) ?? []),
              review,
            ]);
        setReviewsByTurn(byTurn);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [agent.id, phases, version]);
  const [openTraces, setOpenTraces] = useState<ReadonlySet<string>>(new Set());
  const toggleTrace = useCallback((turnId: string, open: boolean) => {
    setOpenTraces((current) => {
      const next = new Set(current);
      if (open) next.add(turnId);
      else next.delete(turnId);
      return next;
    });
  }, []);
  const loadOlder = useRef(chat.loadOlder);
  useLayoutEffect(() => {
    loadOlder.current = chat.loadOlder;
  }, [chat.loadOlder]);
  useEffect(() => {
    if (!reveal || history !== "ready") return;
    const turn = viewport.current?.querySelector<HTMLElement>(
      `[data-turn-id="${CSS.escape(reveal.turnId)}"]`,
    );
    const target = reveal.reviewId
      ? turn?.querySelector<HTMLElement>(
          `[data-review-id="${CSS.escape(reveal.reviewId)}"]`,
        )
      : turn;
    if (turn && reveal.reviewId && !target) return;
    // An older reply: load earlier pages until it is there. After a failed
    // page the reveal waits for "Try again".
    if (!target && before !== null) {
      if (older === "idle") void loadOlder.current();
      return;
    }
    stick.current = false;
    if (!reveal.reviewId) toggleTrace(reveal.turnId, true);
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
    revealed?.();
  }, [
    reveal,
    toggleTrace,
    history,
    revealed,
    turns,
    before,
    older,
    reviewsByTurn,
  ]);

  useEffect(() => {
    if (!notification || history === "loading") return;
    if (history === "error") {
      notificationUnavailable?.(notification.id);
      return;
    }
    const target = viewport.current?.querySelector<HTMLElement>(
      `[data-reminder-id="${CSS.escape(notification.runId)}"]`,
    );
    if (!target) {
      if (before === null) notificationUnavailable?.(notification.id);
      else if (older === "idle") void loadOlder.current();
      return;
    }
    stick.current = false;
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
    notificationLocated?.(notification.id);
  }, [
    notification,
    history,
    before,
    older,
    schedule,
    notificationLocated,
    notificationUnavailable,
  ]);
  const active = turns.find((turn) => turn.state === "streaming");
  const viewport = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const attach = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const [files, setFiles] = useState<string[]>([]);
  const [stopError, setStopError] = useState(false);
  const [stopping, setStopping] = useState(false);

  // Earlier turns go in above the reader: keep what they read in place.
  const shown = useRef<{ first?: string; height: number }>({ height: 0 });
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const first = turns[0]?.turnId;
    const previous = shown.current;
    if (stick.current) node.scrollTop = node.scrollHeight;
    else if (
      previous.first &&
      first !== previous.first &&
      turns.some((turn) => turn.turnId === previous.first)
    )
      node.scrollTop += node.scrollHeight - previous.height;
    shown.current = { first, height: node.scrollHeight };
  }, [turns, unavailable, draft, files, compactions, compacting]);
  // Infinite scroll back: near the top, or while the loaded turns don't fill
  // the transcript yet, load the page before them.
  const nearTop = useCallback(() => {
    const node = viewport.current;
    if (
      node &&
      (node.scrollTop < 400 || node.scrollHeight <= node.clientHeight)
    )
      void loadOlder.current();
  }, []);
  useEffect(() => {
    if (history === "ready" && before !== null && older === "idle") nearTop();
  }, [history, before, older, turns, nearTop]);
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
      {header}
      <div
        ref={viewport}
        className="min-h-0 flex-1 overflow-auto [overflow-anchor:none] [scrollbar-width:thin]"
        tabIndex={0}
        role="region"
        aria-label="Conversation transcript"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          stick.current = scrollHeight - scrollTop - clientHeight < 36;
          nearTop();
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
            ) : history === "error" ? null : !turns.length && !head.length ? (
              <Presence
                key="empty"
                className={cn(
                  "m-auto flex flex-col items-center px-2.5 text-center",
                  layer,
                )}
                {...rise}
              >
                <AgentAvatar
                  name={agent.name}
                  color={agent.color}
                  src={avatar}
                  icon
                  className="size-10"
                />
                <h2 className="mt-3 mb-1 text-base font-semibold">
                  No messages yet
                </h2>
                <p className="text-[13px] text-muted-foreground">
                  Send a message to {agent.name} to start the conversation. This
                  chat starts fresh: {agent.name} knows its project and recalls
                  what it needs.
                </p>
              </Presence>
            ) : (
              <Presence
                key="turns"
                className={cn("mt-auto flex flex-col gap-[18px]", layer)}
                {...rise}
              >
                {/* Room for the earlier-messages status, kept while there
                  are earlier pages so it never shifts the transcript. */}
                {before !== null && (
                  <div
                    role="status"
                    className="flex h-8 items-center justify-center gap-2 text-xs text-muted-foreground"
                  >
                    {older === "loading" ? (
                      <>
                        <LoaderCircle className="size-3 motion-safe:animate-spin" />
                        Loading earlier messages…
                      </>
                    ) : older === "error" ? (
                      <>
                        Earlier messages could not be loaded.
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void loadOlder.current()}
                        >
                          Try again
                        </Button>
                      </>
                    ) : null}
                  </div>
                )}
                <MarksAfter
                  marks={head}
                  agentName={agent.name}
                  openSchedule={openSchedule}
                />
                {/* Turns already there when the list appears don't animate;
                  each new one fades up. */}
                <AnimatePresence initial={false}>
                  {turns.map((turn, index) => {
                    const previous = turns[index - 1];
                    const newDay =
                      !previous ||
                      new Date(previous.sentAt).toDateString() !==
                        new Date(turn.sentAt).toDateString();
                    return [
                      <ChatTurn
                        key={turn.turnId}
                        turn={turn}
                        newDay={newDay}
                        name={agent.name}
                        color={agent.color}
                        avatar={avatar}
                        retryDisabled={
                          turn.state === "failed" &&
                          (!!active || !!compacting || !!unavailable)
                        }
                        retry={retry}
                        recall={recallByTurn.get(turn.turnId)}
                        traceOpen={openTraces.has(turn.turnId)}
                        toggleTrace={toggleTrace}
                        openRecall={openRecall}
                        reviews={reviewsByTurn.get(turn.turnId)}
                        wake={marks.wakes.get(turn.turnId)}
                        chips={marks.chips.get(turn.turnId)}
                        openSchedule={openSchedule}
                      />,
                      ...compactions
                        .filter((item) => item.after === turn.turnId)
                        .map((item) => (
                          <CompactedDivider
                            key={`compacted:${item.after}:${item.at}`}
                            at={item.at}
                          />
                        )),
                      <MarksAfter
                        key={`marks:${turn.turnId}`}
                        marks={marks.after.get(turn.turnId) ?? []}
                        agentName={agent.name}
                        openSchedule={openSchedule}
                      />,
                    ];
                  })}
                  {compacting && (
                    <motion.p
                      key="compacting"
                      role="status"
                      className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
                      {...rise}
                    >
                      <LoaderCircle className="size-3 motion-safe:animate-spin" />
                      {compacting.auto
                        ? "Context almost full. Compacting conversation…"
                        : "Compacting conversation…"}
                    </motion.p>
                  )}
                </AnimatePresence>
              </Presence>
            )}
          </AnimatePresence>
        </div>
      </div>
      {locked ? (
        <div className="mx-auto w-full max-w-[680px] shrink-0 px-5 pb-5">
          {locked}
        </div>
      ) : (
        <form
          className="mx-auto w-full max-w-[680px] shrink-0 px-5 pb-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              active ||
              compacting ||
              unavailable ||
              history !== "ready" ||
              !draft.trim()
            )
              return;
            stick.current = true;
            setStopError(false);
            void chat.send();
            composer.current?.focus();
          }}
        >
          <AnimatePresence initial={false}>
            {stopped && (
              <Fold key="process" className="pb-2.5">
                <Notice icon={<TriangleAlert />} tone="warning" alert>
                  <p className="font-semibold">
                    {halted ? "Agent stopped" : "Agent restarting"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {halted
                      ? "The agent's process stopped unexpectedly. Restart it to keep chatting."
                      : "The agent's process stopped unexpectedly and is restarting."}{" "}
                    Your draft is safe.
                  </p>
                  {halted && (
                    <Button
                      className="mt-2"
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={agentProcess.restart}
                    >
                      Restart agent
                    </Button>
                  )}
                </Notice>
              </Fold>
            )}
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
          <Reveal show={!!compactError}>
            <div className="mb-2.5">
              <Notice icon={<TriangleAlert />} tone="warning" alert>
                <p className="font-semibold">Not compacted</p>
                <p className="text-xs text-muted-foreground">{compactError}</p>
                <Button
                  className="mt-2"
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={chat.dismissCompactError}
                >
                  Dismiss
                </Button>
              </Notice>
            </div>
          </Reveal>
          <Reveal show={stopError}>
            <p role="alert" className="mb-2 text-sm text-destructive">
              Could not stop the reply. Try again.
            </p>
          </Reveal>
          <div className="rounded-xl border border-input bg-composer p-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
            <ChatEmojiInput
              key={agent.id}
              composer={composer}
              draft={draft}
              label={`Message ${agent.name}`}
              change={chat.draftChange}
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
                        : !!compacting ||
                          !!unavailable ||
                          history !== "ready" ||
                          !draft.trim()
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
      )}
    </section>
  );
}
