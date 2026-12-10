import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { Button } from "./components/ui/button";
import { SidebarInset } from "./components/ui/sidebar";
import { clampChatWidth, defaultChatWidth, minChatWidth } from "./chat-state";
import { glide, instant, useReduceMotion } from "./lib/motion";

const key = "chat_panel_width";

export function ChatLayout({
  name,
  showAgents,
  children,
}: {
  name: string;
  showAgents: () => void;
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
        <nav
          aria-label="Agent page"
          className="flex h-[57px] shrink-0 items-center gap-2 border-b px-4"
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={showAgents}
            className="px-1 text-muted-foreground"
          >
            Agents
          </Button>
          <ChevronRight
            className="size-3 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span
            aria-current="page"
            className="truncate text-sm font-semibold"
            title={name}
          >
            {name}
          </span>
          <span className="ml-auto hidden text-xs text-muted-foreground min-[1050px]:block">
            Overview
          </span>
        </nav>
      </SidebarInset>
      {/* Keyboard steps and the double-click reset glide; a drag follows the
          pointer directly. */}
      <motion.div
        className="relative flex min-h-0 shrink-0 flex-col border-l"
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
      </motion.div>
    </div>
  );
}
