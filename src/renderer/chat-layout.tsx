import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import type { ChatAgent } from "../shared/shell";
import { SidebarInset } from "./components/ui/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { AgentAvatar } from "./ui/feedback";
import { clampChatWidth, defaultChatWidth, minChatWidth } from "./chat-state";
import { AmbientWave } from "./theme/ambient-wave";
import { glide, instant, useReduceMotion } from "./lib/motion";

const key = "chat_panel_width";

/** "archived" is the Archived projects view, reached from the sidebar and
 *  the Projects tab. */
export type AgentTab =
  "projects" | "tasks" | "schedule" | "memory" | "overview" | "archived";

const tabTrigger =
  "h-9 flex-none rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none dark:data-[state=active]:border-primary dark:data-[state=active]:bg-transparent";

/** The agent page: its name with Projects, Tasks, Schedule, Memory and Overview
 *  right below it, and the chat in a full-height, resizable column on the
 *  right beside every tab. */
export function ChatLayout({
  agent,
  tab,
  setTab,
  projects,
  memory,
  overview,
  tasks,
  schedule,
  archived,
  children,
}: {
  agent: ChatAgent;
  tab: AgentTab;
  setTab: (tab: AgentTab) => void;
  projects: ReactNode;
  memory: ReactNode;
  overview: ReactNode;
  tasks: ReactNode;
  schedule: ReactNode;
  archived: ReactNode;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [available, setAvailable] = useState(672);
  const [preferred, setPreferred] = useState(
    () => Number(localStorage.getItem(key)) || defaultChatWidth,
  );
  const [dragWidth, setDragWidth] = useState<number>();
  const reduce = useReduceMotion();
  const width = clampChatWidth(dragWidth ?? preferred, available);
  const max = clampChatWidth(Infinity, available);
  function save(next: number) {
    setPreferred(next);
    localStorage.setItem(key, String(next));
  }

  useLayoutEffect(() => {
    const element = container.current!;
    setAvailable(element.clientWidth);
    const observer = new ResizeObserver(() =>
      setAvailable(element.clientWidth),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={container}
      className={`flex min-w-0 flex-1 overflow-hidden ${dragWidth === undefined ? "" : "cursor-col-resize select-none"}`}
    >
      <SidebarInset className="min-w-0 overflow-hidden">
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as AgentTab)}
          className="min-h-0 flex-1 gap-0"
        >
          <header className="flex shrink-0 flex-col gap-2 border-b px-6 pt-4 max-[900px]:px-4">
            <div className="flex min-w-0 items-center gap-3">
              <AgentAvatar
                name={agent.name}
                color={agent.color}
                agent={agent}
                className="size-10 text-base"
              />
              <div className="min-w-0">
                <h1 className="truncate text-xl" title={agent.name}>
                  {agent.name}
                </h1>
                <p className="text-xs text-muted-foreground">Chat agent</p>
              </div>
            </div>
            <TabsList
              aria-label={`${agent.name} page`}
              className="h-auto gap-5 rounded-none bg-transparent p-0"
            >
              <TabsTrigger value="projects" className={tabTrigger}>
                Projects
              </TabsTrigger>
              <TabsTrigger value="tasks" className={tabTrigger}>
                Tasks
              </TabsTrigger>
              <TabsTrigger value="schedule" className={tabTrigger}>
                Schedule
              </TabsTrigger>
              <TabsTrigger value="memory" className={tabTrigger}>
                Memory
              </TabsTrigger>
              <TabsTrigger value="overview" className={tabTrigger}>
                Overview
              </TabsTrigger>
            </TabsList>
          </header>
          <TabsContent value="projects" className="min-h-0 overflow-auto">
            {tab === "projects" && projects}
          </TabsContent>
          <TabsContent value="tasks" className="min-h-0 overflow-auto">
            {tab === "tasks" && tasks}
          </TabsContent>
          <TabsContent value="schedule" className="min-h-0 overflow-auto">
            {tab === "schedule" && schedule}
          </TabsContent>
          <TabsContent value="archived" className="min-h-0 overflow-auto">
            {tab === "archived" && archived}
          </TabsContent>
          <TabsContent value="memory" className="min-h-0 overflow-auto">
            {memory}
          </TabsContent>
          <TabsContent value="overview" className="min-h-0 overflow-auto">
            {overview}
          </TabsContent>
        </Tabs>
      </SidebarInset>
      {/* Keyboard steps and the double-click reset glide; a drag follows the
          pointer directly. */}
      <motion.div
        className="relative isolate flex min-h-0 shrink-0 flex-col border-l bg-chat-background"
        initial={false}
        animate={{ width }}
        transition={dragWidth === undefined && !reduce ? glide : instant}
        id="agent-chat"
      >
        <div
          role="separator"
          aria-label="Resize chat panel"
          aria-controls="agent-chat"
          aria-describedby="chat-divider-help"
          aria-orientation="vertical"
          aria-valuemin={minChatWidth}
          aria-valuemax={max}
          aria-valuenow={width}
          aria-valuetext={`${width} pixels`}
          tabIndex={0}
          className="chat-divider"
          data-dragging={dragWidth !== undefined}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            // Start from the width on screen: a keyboard step or a reset
            // may still be gliding towards `width`.
            const shown = Math.round(
              event.currentTarget.parentElement!.getBoundingClientRect().width,
            );
            drag.current = { x: event.clientX, width: shown };
            setDragWidth(shown);
          }}
          onPointerMove={(event) => {
            if (
              drag.current &&
              event.currentTarget.hasPointerCapture(event.pointerId)
            )
              setDragWidth(
                clampChatWidth(
                  drag.current.width + drag.current.x - event.clientX,
                  available,
                ),
              );
          }}
          onPointerUp={(event) => {
            if (
              !drag.current ||
              !event.currentTarget.hasPointerCapture(event.pointerId)
            )
              return;
            if (drag.current.x !== event.clientX)
              save(
                clampChatWidth(
                  drag.current.width + drag.current.x - event.clientX,
                  available,
                ),
              );
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            setDragWidth(undefined);
          }}
          onDoubleClick={() => save(defaultChatWidth)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 40 : 16;
            const next = {
              ArrowLeft: width + step,
              ArrowRight: width - step,
              Home: minChatWidth,
              End: max,
            }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const clamped = clampChatWidth(next, available);
            if (clamped !== width) save(clamped);
          }}
        />
        <span className="sr-only" id="chat-divider-help">
          Arrow Left widens the chat. Arrow Right narrows it. Home and End go to
          the limits. Double-click resets the width.
        </span>
        {children}
        <AmbientWave intensity={0.5} />
      </motion.div>
    </div>
  );
}
