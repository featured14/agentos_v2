import {
  AnimatePresence,
  motion,
  type Target,
  type TargetAndTransition,
  type Transition,
  type Variants,
} from "motion/react";
import type { ReactNode } from "react";

/* Shared motion tokens for the renderer: short, soft and never bouncy.
   Motion writes inline styles through the DOM style API, which the
   style-src 'self' CSP allows. Don't use AnimatePresence mode="popLayout" or
   AnimateView: both inject <style> elements, which the CSP blocks. */

export const ease = [0.22, 1, 0.36, 1] as const;

export const duration = {
  exit: 0.1,
  fast: 0.15,
  base: 0.2,
  slow: 0.25,
} as const;

/** The default for every animation (set once on MotionConfig). */
export const transition: Transition = { duration: duration.base, ease };

/** Layout moves (cards and rows gliding to their new place). */
export const glide: Transition = { duration: duration.slow, ease };

const quickExit: Transition = { duration: duration.exit, ease };

/** Views: fade in with a small lift, fade out quickly. */
export const rise = {
  initial: { opacity: 0, y: 6 } satisfies Target,
  animate: { opacity: 1, y: 0 } satisfies Target,
  exit: { opacity: 0, transition: quickExit },
};

/** Inline elements (badges): a plain cross-fade. */
export const fade = {
  initial: { opacity: 0 } satisfies Target,
  animate: { opacity: 1 } satisfies Target,
  exit: { opacity: 0, transition: quickExit },
  transition: { duration: duration.fast, ease },
};

/** Block elements that come and go (notices, errors, rows): fade while the
 *  height opens or closes, so the content below glides instead of jumping.
 *  Overflow is clipped only while the height animates, so focus rings show. */
export const reveal = {
  initial: { opacity: 0, height: 0, overflow: "hidden" } satisfies Target,
  animate: {
    opacity: 1,
    height: "auto",
    transitionEnd: { overflow: "visible" },
  } satisfies TargetAndTransition,
  exit: {
    opacity: 0,
    height: 0,
    overflow: "hidden",
    transition: { duration: duration.fast, ease },
  },
};

/** A list whose items come in one after another. */
export const stagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.04 } },
};

export const staggerItem: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0 },
  exit: { opacity: 0, scale: 0.97, transition: quickExit },
};

/** Direction-aware step change: +1 slides in from the right, -1 from the left. */
export const slide: Variants = {
  enter: (direction: number) => ({ opacity: 0, x: 16 * direction }),
  center: { opacity: 1, x: 0 },
};

/** Shows or hides a block element with `reveal`. */
export function Reveal({
  show,
  className,
  children,
}: {
  show: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div className={className} {...reveal}>
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
