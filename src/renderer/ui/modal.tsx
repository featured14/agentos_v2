import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { fade } from "../lib/motion";
import { cn } from "../lib/utils";
import { IconButton } from "./controls";

/* A modal dialog for the Tasks and Projects views. Not Radix Dialog: its
   modal mode injects a <style> element that the style-src 'self' CSP
   refuses (see delete-agent.tsx). The app root is inert while it shows;
   portaled menus, selects, popovers and tooltips opened from it stay usable
   and stack above it (the kit gives them z-[70], this layer is z-[60]). Escape, the close
   button and a backdrop click call `close`; focus returns to the control
   that opened it. */
export function Modal({
  title,
  kicker,
  description,
  close,
  wide,
  children,
}: {
  title: ReactNode;
  kicker?: ReactNode;
  description?: ReactNode;
  close(): void;
  wide?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const root = document.getElementById("root");
    const wasInert = root?.inert ?? false;
    if (root) root.inert = true;
    const first =
      panel.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      panel.current?.querySelector<HTMLElement>("h2");
    first?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      // A select or menu open inside the dialog closes first.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[data-radix-popper-content-wrapper]")) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (root) root.inert = wasInert;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[60] grid place-items-center p-4">
      <motion.div
        aria-hidden="true"
        className="absolute inset-0 bg-black/40"
        {...fade}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => latest.current()}
      />
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className={cn(
          "relative flex max-h-[min(88vh,100%)] w-[min(30rem,100%)] flex-col rounded-xl border bg-popover text-popover-foreground shadow-lg",
          wide && "w-[min(44rem,100%)]",
        )}
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
      >
        <header className="flex items-start gap-3 border-b px-5 pt-4 pb-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {kicker && (
              <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase [&>svg]:size-3.5">
                {kicker}
              </p>
            )}
            <h2
              id={titleId}
              tabIndex={-1}
              className="text-base font-semibold tracking-[-0.01em] break-words outline-none"
            >
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="text-sm text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          <IconButton
            aria-label="Close dialog"
            icon={<X />}
            onClick={() => latest.current()}
          />
        </header>
        <div className="min-h-0 overflow-auto px-5 py-4">{children}</div>
      </motion.div>
    </div>,
    document.body,
  );
}
