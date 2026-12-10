import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, useIsPresent } from "motion/react";
import type { ChatAgent } from "../shared/shell";
import { duration, ease, fade, Reveal } from "./lib/motion";
import { Button } from "./ui/controls";

/* Asks before deleting an agent. Not Radix AlertDialog: its modal mode
   injects a <style> element that the style-src 'self' CSP refuses. The caller
   makes the rest of the app (and an open agent dialog) inert while it shows.
   Escape and Cancel put focus back on `returnTo`. */
export function DeleteAgent({
  agent,
  returnTo,
  cancel,
  deleted,
}: {
  agent: ChatAgent;
  /** Where focus goes back on Cancel: the control that asked. */
  returnTo: () => HTMLElement | null;
  cancel(): void;
  deleted(warning?: string): void;
}) {
  const present = useIsPresent();
  const title = useId();
  const description = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = useRef({ busy, cancel, returnTo });
  state.current = { busy, cancel, returnTo };
  const dismiss = () => {
    if (state.current.busy) return;
    state.current.cancel();
    state.current.returnTo()?.focus({ preventScroll: true });
  };
  useEffect(() => cancelButton.current?.focus(), []);
  // On capture, before the agent dialog's own Escape (which checks
  // defaultPrevented), so Escape only cancels the deletion.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismiss();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
    // `dismiss` reads the latest props from the ref.
  }, []);
  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const result = await window.shell.agentDelete(agent.id);
      if ("error" in result) setError(result.error);
      else {
        deleted(result.warning);
        return;
      }
    } catch {
      setError("The agent could not be deleted. Try again.");
    }
    setBusy(false);
  }
  return createPortal(
    <div
      className="fixed inset-0 z-[60] grid place-items-center p-4"
      inert={!present}
    >
      <motion.div
        aria-hidden="true"
        className="absolute inset-0 bg-black/40"
        {...fade}
        onMouseDown={(event) => event.preventDefault()}
        onClick={dismiss}
      />
      <motion.div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={description}
        className="relative flex w-[min(24rem,100%)] flex-col gap-4 rounded-xl border bg-popover p-5 text-popover-foreground shadow-lg"
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{
          opacity: 0,
          scale: 0.98,
          transition: { duration: duration.exit, ease },
        }}
      >
        <div className="flex flex-col gap-1">
          <h3 id={title} className="text-base font-semibold break-words">
            Delete {agent.name}?
          </h3>
          <p id={description} className="small muted">
            This removes its chat history.
          </p>
        </div>
        <Reveal show={!!error}>
          <p className="fail small" role="alert">
            {error}
          </p>
        </Reveal>
        <div className="flex justify-end gap-2">
          <Button
            ref={cancelButton}
            variant="outline"
            disabled={busy}
            onClick={dismiss}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </motion.div>
    </div>,
    document.body,
  );
}
