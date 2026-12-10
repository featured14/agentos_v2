import {
  AnimatePresence,
  motion,
  useIsPresent,
  type HTMLMotionProps,
  type Target,
  type TargetAndTransition,
  type Transition,
  type Variants,
} from "motion/react";
import { useSyncExternalStore, type ReactNode } from "react";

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
  morph: 0.32,
} as const;

const reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");

/** The live Reduce Motion setting. MotionConfig reducedMotion="user" covers
 *  enter animations, but Motion reads it once per element and layout
 *  animations ignore it, so anything that moves an element already on screen
 *  (heights, widths, layout glides) passes this value explicitly. */
export function useReduceMotion() {
  return useSyncExternalStore(
    (change) => {
      reduceQuery.addEventListener("change", change);
      return () => reduceQuery.removeEventListener("change", change);
    },
    () => reduceQuery.matches,
  );
}

/** Snaps a layout glide when Reduce Motion is on. */
export const instant: Transition = { duration: 0 };

/** The default for every animation (set once on MotionConfig). */
export const transition: Transition = { duration: duration.base, ease };

/** Layout moves (cards and rows gliding to their new place). */
export const glide: Transition = { duration: duration.slow, ease };

/** Shared-element morphs (a card growing into a dialog and back): a little
 *  longer than a glide, as the element travels and changes size. */
export const morph: Transition = { duration: duration.morph, ease };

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

/** A motion.div for AnimatePresence children. It goes inert while it exits,
 *  so a control that is fading out can't be focused or clicked. */
export function Presence(props: HTMLMotionProps<"div">) {
  const present = useIsPresent();
  return <motion.div inert={!present} {...props} />;
}

/** An AnimatePresence child that opens and folds with `reveal`. With Reduce
 *  Motion it snaps, even if the setting changed after it mounted. */
export function Fold({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReduceMotion();
  return (
    <Presence
      className={className}
      initial={reveal.initial}
      animate={reveal.animate}
      exit={reduce ? { ...reveal.exit, transition: instant } : reveal.exit}
      transition={reduce ? instant : transition}
    >
      {children}
    </Presence>
  );
}

/** Shows or hides a block element with `Fold`. */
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
      {show && <Fold className={className}>{children}</Fold>}
    </AnimatePresence>
  );
}
