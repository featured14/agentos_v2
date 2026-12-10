import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  duration,
  ease,
  fade,
  morph,
  Presence,
  useReduceMotion,
} from "./lib/motion";
import { Button } from "./ui/controls";

/* The add and edit agent dialog. Not Radix Dialog: its modal mode blocks
   scrolling with react-remove-scroll, which injects a <style> element that the
   style-src 'self' CSP refuses. Instead the rest of the app goes inert while
   the dialog is open (the caller sets `inert` on it), which keeps focus and
   clicks inside the dialog and the popovers it portals to <body>. */

const Labels = createContext({ title: "", description: "" });

/** The dialog's title row, which labels and describes it. */
export function DialogHeader({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  const ids = useContext(Labels);
  return (
    <header className="flex min-h-16 shrink-0 items-center justify-between gap-3 border-b px-6 py-3 max-[840px]:px-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 id={ids.title} className="text-lg leading-tight font-semibold">
          {title}
        </h2>
        <p id={ids.description} className="small muted">
          {description}
        </p>
      </div>
      {children}
    </header>
  );
}

/**
 * A centred panel over a dimmed backdrop. With `layoutId` the panel morphs
 * from the card that shares it and back into whichever card holds it when the
 * dialog closes; its content fades in once the panel has grown. With Reduce
 * Motion it is a plain fade.
 *
 * Escape, a backdrop click and the content's own Cancel (`request`) ask to
 * close; with unsaved changes they ask for confirmation first. While `locked`
 * (an activation or upload is running) the dialog stays open.
 */
export function AgentDialog({
  layoutId,
  dirty,
  locked,
  covered,
  close,
  children,
}: {
  layoutId?: string;
  dirty: boolean;
  locked: boolean;
  /** Another dialog (the delete confirmation) is over this one. */
  covered?: boolean;
  close(): void;
  children(request: () => void): ReactNode;
}) {
  const reduce = useReduceMotion();
  const present = useIsPresent();
  const title = useId();
  const description = useId();
  const [confirming, setConfirming] = useState(false);
  const state = useRef({ dirty, locked, confirming, close, present });
  state.current = { dirty, locked, confirming, close, present };
  const request = () => {
    const { dirty, locked, close, present, confirming } = state.current;
    if (locked || !present || confirming) return;
    if (dirty) {
      restore.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setConfirming(true);
    } else close();
  };
  // Keep editing (or Escape) puts focus back where it was in the wizard,
  // once the content is no longer inert.
  const restore = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (confirming) return;
    restore.current?.focus({ preventScroll: true });
    restore.current = null;
  }, [confirming]);
  // On the document, in the bubble phase: a select, menu or popover inside
  // the dialog handles Escape first (on capture) and marks it handled.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (state.current.confirming) setConfirming(false);
      else request();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // `request` reads the latest props from the ref.
  }, []);
  const morphing = !reduce && !!layoutId;
  return createPortal(
    <div
      className="fixed inset-0 z-50 grid place-items-center p-8 max-[840px]:p-4"
      inert={!present || covered}
    >
      <motion.div
        aria-hidden="true"
        className="absolute inset-0 bg-black/50"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: duration.base, ease }}
        // Keep focus where it is, so Keep editing can return to it.
        onMouseDown={(event) => event.preventDefault()}
        onClick={request}
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={description}
        layoutId={morphing ? layoutId : undefined}
        className="relative flex h-[min(46rem,100%)] w-[min(57rem,100%)] flex-col overflow-hidden border bg-card text-card-foreground shadow-lg"
        // A motion style, so Motion corrects the radius while the panel scales.
        style={{ borderRadius: 14 }}
        {...(morphing
          ? { transition: { layout: morph } }
          : { ...fade, transition: { duration: duration.base, ease } })}
      >
        {/* The content fades in as the panel starts to grow, and leaves
            first. */}
        <motion.div
          className="flex min-h-0 flex-1 flex-col"
          inert={confirming}
          initial={{ opacity: 0 }}
          animate={{
            opacity: 1,
            transition: {
              duration: duration.base,
              ease,
            },
          }}
          exit={{ opacity: 0, transition: { duration: duration.exit, ease } }}
        >
          <Labels value={{ title, description }}>{children(request)}</Labels>
        </motion.div>
        <AnimatePresence>
          {confirming && (
            <Confirm
              keep={() => setConfirming(false)}
              discard={() => {
                restore.current = null;
                setConfirming(false);
                close();
              }}
            />
          )}
        </AnimatePresence>
      </motion.div>
    </div>,
    document.body,
  );
}

function Confirm({ keep, discard }: { keep(): void; discard(): void }) {
  const title = useId();
  const description = useId();
  const keepButton = useRef<HTMLButtonElement>(null);
  useEffect(() => keepButton.current?.focus(), []);
  return (
    <Presence
      className="absolute inset-0 grid place-items-center bg-background/60 p-4"
      {...fade}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={description}
        className="flex w-[min(24rem,100%)] flex-col gap-4 rounded-xl border bg-popover p-5 text-popover-foreground shadow-lg"
      >
        <div className="flex flex-col gap-1">
          <h3 id={title} className="text-base font-semibold">
            Discard unsaved changes?
          </h3>
          <p id={description} className="small muted">
            Your changes to this agent will be lost.
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <Button ref={keepButton} variant="outline" onClick={keep}>
            Keep editing
          </Button>
          <Button variant="destructive" onClick={discard}>
            Discard
          </Button>
        </div>
      </div>
    </Presence>
  );
}
