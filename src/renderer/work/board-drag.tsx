import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { animate, motion, useMotionValue } from "motion/react";
import type { Task, TaskStatus } from "../../shared/tasks";
import { instant, spring, useReduceMotion } from "../lib/motion";
import { cn } from "../lib/utils";

/** A card being dragged: the lane under the pointer (null outside every
 *  lane) and whether it is still following the pointer or settling. */
export type BoardDrag = {
  task: Task;
  over: TaskStatus | null;
  phase: "drag" | "settle";
  width: number;
  height: number;
};

/** The user may drop a card on any other column (the board rules for the
 *  user); its own column, or outside the board, snaps it back. */
export const canDrop = (task: Task, to: TaskStatus | null): to is TaskStatus =>
  to !== null && to !== task.status;

/** Movement (px) before a press on a card becomes a drag, so a click still
 *  opens the task. */
const threshold = 5;

/** Within this distance (px) of the board scroller's left or right edge a
 *  drag scrolls the board, faster the closer the pointer is to the edge. */
const edge = 48;
const maxStep = 16;

/**
 * Pointer drag and drop of board cards between lanes (`[data-lane]`). The
 * card lifts into a floating copy that follows the pointer; the lane under
 * it is highlighted and shows a placeholder where the card will land. On a
 * valid drop the copy settles into the placeholder and `drop` runs; anywhere
 * else it glides back. Escape cancels. Near the left or right edge of the
 * board's scroller (`[data-board-scroll]`) the board scrolls sideways, so
 * lanes out of view can be reached. The keyboard alternative is the Status
 * select in the task dialog.
 */
export function useBoardDrag(drop: (task: Task, to: TaskStatus) => void) {
  const [drag, setDrag] = useState<BoardDrag>();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const placeholder = useRef<HTMLDivElement>(null);
  const reduce = useReduceMotion();
  const latest = useRef({ drop, reduce });
  latest.current = { drop, reduce };
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);

  function start(event: ReactPointerEvent<HTMLElement>, task: Task) {
    if (event.button !== 0 || !event.isPrimary || stop.current) return;
    const card = event.currentTarget;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    let over: TaskStatus | null = task.status;
    let offset = { x: 0, y: 0 };
    let pointer = { x: startX, y: startY };
    let frame = 0;
    const scroller = card.closest<HTMLElement>("[data-board-scroll]");
    // The lane under a point; the floating card ignores the pointer.
    const laneAt = (pointX: number, pointY: number) =>
      (document
        .elementsFromPoint(pointX, pointY)
        .map((element) => element.closest<HTMLElement>("[data-lane]"))
        .find(Boolean)?.dataset.lane as TaskStatus | undefined) ?? null;
    // A pointer click that ends a drag (even one cancelled with Escape
    // before the release) must not open the card. Keyboard clicks
    // (detail 0) pass.
    const swallow = (next: MouseEvent) => {
      if (next.detail === 0) return;
      next.preventDefault();
      next.stopPropagation();
    };
    const disarm = () => {
      window.removeEventListener("click", swallow, true);
      window.removeEventListener("pointerdown", disarm, true);
    };
    const released = () => {
      window.removeEventListener("pointerup", released, true);
      window.removeEventListener("pointercancel", released, true);
      // The click follows the release in the same task.
      setTimeout(disarm);
    };

    const move = (next: PointerEvent) => {
      if (!dragging) {
        if (
          Math.hypot(next.clientX - startX, next.clientY - startY) < threshold
        )
          return;
        dragging = true;
        window.addEventListener("click", swallow, true);
        window.addEventListener("pointerup", released, true);
        window.addEventListener("pointercancel", released, true);
        // A release lost outside the window: the next press disarms it.
        window.addEventListener("pointerdown", disarm, true);
        const rect = card.getBoundingClientRect();
        offset = { x: startX - rect.left, y: startY - rect.top };
        setDrag({
          task,
          over,
          phase: "drag",
          width: rect.width,
          height: rect.height,
        });
      }
      pointer = { x: next.clientX, y: next.clientY };
      x.set(next.clientX - offset.x);
      y.set(next.clientY - offset.y);
      hover();
      if (scroller && !frame) frame = requestAnimationFrame(scroll);
    };
    const hover = () => {
      const target = laneAt(pointer.x, pointer.y);
      if (target !== over) {
        over = target;
        setDrag((current) => current && { ...current, over: target });
      }
    };
    // Scrolls the board while the pointer rests near its edge, then checks
    // which lane is now under the pointer.
    const scroll = () => {
      frame = 0;
      if (!scroller) return;
      const box = scroller.getBoundingClientRect();
      // Only inside the board: a pointer over the chat or the sidebar
      // does not scroll it.
      if (
        pointer.y < box.top ||
        pointer.y > box.bottom ||
        pointer.x < box.left ||
        pointer.x > box.right
      )
        return;
      const step =
        pointer.x < box.left + edge
          ? -Math.ceil(((box.left + edge - pointer.x) / edge) * maxStep)
          : pointer.x > box.right - edge
            ? Math.ceil(((pointer.x - (box.right - edge)) / edge) * maxStep)
            : 0;
      if (!step) return;
      const before = scroller.scrollLeft;
      scroller.scrollLeft += Math.max(-maxStep, Math.min(maxStep, step));
      if (scroller.scrollLeft === before) return;
      hover();
      frame = requestAnimationFrame(scroll);
    };
    const finish = (cancelled: boolean) => {
      cleanup();
      if (!dragging) {
        stop.current = undefined;
        return;
      }
      const target = cancelled ? null : over;
      const valid = canDrop(task, target);
      setDrag(
        (current) =>
          current && {
            ...current,
            over: valid ? target : null,
            phase: "settle",
          },
      );
      // Settle into the placeholder, or glide back to the card's place.
      requestAnimationFrame(() => {
        const rect =
          (valid ? placeholder.current : null)?.getBoundingClientRect() ??
          card.getBoundingClientRect();
        const transition = latest.current.reduce ? instant : spring;
        void Promise.all([
          animate(x, rect.left, transition),
          animate(y, rect.top, transition),
        ]).then(() => {
          if (valid) latest.current.drop(task, target);
          setDrag(undefined);
          stop.current = undefined;
        });
      });
    };
    // Hit-test again: the board may have scrolled under a still pointer.
    const up = (next: PointerEvent) => {
      if (dragging) over = laneAt(next.clientX, next.clientY);
      finish(false);
    };
    const cancel = () => finish(true);
    const key = (next: KeyboardEvent) => {
      if (next.key !== "Escape") return;
      next.preventDefault();
      next.stopPropagation();
      finish(true);
    };
    function cleanup() {
      cancelAnimationFrame(frame);
      frame = 0;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key, true);
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key, true);
    stop.current = cleanup;
  }

  /** The floating card and a full-window layer that shows the cursor
   *  (grabbing, or not-allowed outside the lanes). */
  function layer(content: ReactNode) {
    if (!drag) return null;
    return createPortal(
      <>
        <div
          aria-hidden="true"
          data-drag-layer={drag.over === null ? "not-allowed" : "allowed"}
          className={cn(
            "fixed inset-0 z-[55]",
            drag.over === null ? "cursor-not-allowed" : "cursor-grabbing",
          )}
        />
        <motion.div
          aria-hidden="true"
          data-drag-card={drag.task.number}
          className="pointer-events-none fixed top-0 left-0 z-[56] rounded-md shadow-xl ring-1 ring-primary/40"
          style={{ x, y, width: drag.width }}
          initial={{ scale: 1, rotate: 0 }}
          animate={
            drag.phase === "drag"
              ? { scale: 1.03, rotate: 1.5 }
              : { scale: 1, rotate: 0 }
          }
          transition={reduce ? instant : spring}
        >
          {content}
        </motion.div>
      </>,
      document.body,
    );
  }

  return { drag, start, placeholder, layer };
}

/** Where the dragged card will land in a lane. */
export function DropPlaceholder({
  height,
  ref,
}: {
  height: number;
  ref: React.Ref<HTMLDivElement>;
}) {
  const reduce = useReduceMotion();
  return (
    <motion.div
      ref={ref}
      aria-hidden="true"
      data-drop-placeholder
      className="rounded-md border-2 border-dashed border-primary/60 bg-primary/5"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height, opacity: 1 }}
      transition={reduce ? instant : spring}
    />
  );
}
