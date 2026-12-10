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
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { cn } from "./utils";

/* Shared motion tokens for the renderer: short, soft and never bouncy.
   Interactive transitions (view changes, wizard steps, glides, the morph) are
   critically damped springs: they start at full speed in the first frame, so
   a click answers at once, and settle softly. Exits are very short, and views
   cross-fade (stacked in one grid cell) instead of waiting for each other.
   Motion writes inline styles through the DOM style API, which the
   style-src 'self' CSP allows. Don't use AnimatePresence mode="popLayout" or
   AnimateView: both inject <style> elements, which the CSP blocks. */

export const ease = [0.22, 1, 0.36, 1] as const;

export const duration = {
  exit: 0.1,
  fast: 0.15,
  base: 0.2,
} as const;

/** A quick spring without overshoot, for anything that answers a click. */
export const spring: Transition = {
  type: "spring",
  bounce: 0,
  visualDuration: 0.22,
};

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
export const glide: Transition = spring;

/** Shared-element morphs (a card growing into a dialog and back): a little
 *  longer than a glide, as the element travels and changes size. */
export const morph: Transition = { ...spring, visualDuration: 0.26 };

const quickExit: Transition = { duration: duration.exit, ease };

/** Views: fade in with a small lift, fade out quickly. Put entering and
 *  exiting views in the same grid cell (`stack` on the parent, `layer` on the
 *  views), so they cross-fade in place instead of waiting for each other. */
export const rise = {
  initial: { opacity: 0, y: 6 } satisfies Target,
  animate: { opacity: 1, y: 0 } satisfies Target,
  exit: { opacity: 0, transition: quickExit },
  transition: spring,
};

/** A single-cell grid whose children (`layer`) overlap while they cross-fade. */
export const stack = "grid grid-cols-[minmax(0,1fr)]";
export const layer = "[grid-area:1/1]";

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
  exit: {
    opacity: 0,
    scale: 0.9,
    transition: { duration: duration.fast, ease },
  },
};

/** Direction-aware step change: +1 slides in from the right, -1 from the left. */
export const slide: Variants = {
  enter: (direction: number) => ({ opacity: 0, x: 16 * direction }),
  center: { opacity: 1, x: 0, transition: spring },
};

/** A motion.div for AnimatePresence children. It goes inert while it exits,
 *  so a control that is fading out can't be focused or clicked. */
export function Presence(props: HTMLMotionProps<"div">) {
  const present = useIsPresent();
  return <motion.div inert={!present} {...props} />;
}

type Layer = { id: string; view: string; node: ReactNode };

/** Main views: the new one rises in over the old one, which fades out (inert)
 *  in the same grid cell, so a click answers at once without layout jumps.
 *  Not AnimatePresence: its exit waits on every motion element inside the
 *  view and could leave a busy view on screen. A leaving view goes when its
 *  fade ends, or after 400 ms at the latest. Each `id` is one visit. */
export function CrossFade({
  id,
  view,
  className,
  layerClassName,
  children,
}: {
  id: string;
  /** Exposed as data-view on the view's layer. */
  view: string;
  className?: string;
  layerClassName?: string;
  children: ReactNode;
}) {
  const [leaving, setLeaving] = useState<Layer[]>([]);
  const [first] = useState(id);
  const last = useRef<Layer>({ id, view, node: children });
  if (last.current.id !== id) {
    const previous = last.current;
    setLeaving((items) => [
      ...items.filter((item) => item.id !== previous.id),
      previous,
    ]);
  }
  last.current = { id, view, node: children };
  const drop = (gone: string) =>
    setLeaving((items) => items.filter((item) => item.id !== gone));
  // One keyed list, so the view that starts leaving keeps its DOM and state.
  return (
    <div className={cn(stack, className)}>
      {[
        ...leaving.map((item) => (
          <ViewLayer
            key={item.id}
            view={item.view}
            className={layerClassName}
            leave={() => drop(item.id)}
          >
            {item.node}
          </ViewLayer>
        )),
        <ViewLayer
          key={id}
          view={view}
          className={layerClassName}
          enter={id !== first}
        >
          {children}
        </ViewLayer>,
      ]}
    </div>
  );
}

function ViewLayer({
  view,
  className,
  enter,
  leave,
  children,
}: {
  view: string;
  className?: string;
  enter?: boolean;
  /** Set while the view leaves: called once it has faded out. */
  leave?: () => void;
  children: ReactNode;
}) {
  const done = useRef(leave);
  done.current = leave;
  const leaving = !!leave;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => done.current?.(), 400);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <motion.div
      data-view={view}
      inert={leaving}
      className={cn(layer, className)}
      initial={enter ? rise.initial : false}
      animate={leaving ? { opacity: 0, transition: quickExit } : rise.animate}
      transition={spring}
      // Only the fade-out ends a leaving view, not a late enter.
      onAnimationComplete={(target) => {
        if ((target as { opacity?: number }).opacity === 0) done.current?.();
      }}
    >
      {children}
    </motion.div>
  );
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
