import { useLayoutEffect, useRef, useState } from "react";
import { EllipsisVertical, MessageSquare, Plus } from "lucide-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { runtimes } from "../shared/runtimes";
import type { ChatAgent } from "../shared/shell";
import { useAvatarAsset } from "./avatar-asset";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Skeleton } from "./components/ui/skeleton";
import {
  glide,
  instant,
  layer,
  morph,
  stagger,
  staggerItem,
  useReduceMotion,
} from "./lib/motion";
import { cn } from "./lib/utils";
import { Button } from "./ui/controls";
import { AgentAvatar } from "./ui/feedback";

const MotionCard = motion.create(Card);
/** How a card takes part in the add and edit dialog's morph. */
export type Morph = {
  /** The card's layoutId, shared with the dialog panel it grows into. */
  layoutId: string;
  /** The card the dialog is (or was last) morphing from or into: it
   *  animates its size too, not only its position. */
  active: boolean;
  /** The dialog landed here when it created this agent: no enter fade. */
  landed?: boolean;
};
// Cards fade up one after another and glide to a new place when the grid
// changes; "position" keeps the text crisp (no scale correction). The card a
// dialog morphs from or into also scales. A card that is leaving goes inert,
// so its buttons can't be used (or found) while it fades. The radius is a motion style,
// so Motion corrects it while the card scales.
function useCardMotion({ layoutId, active, landed }: Morph) {
  const present = useIsPresent();
  const reduce = useReduceMotion();
  return {
    inert: !present,
    "aria-hidden": !present || undefined,
    variants: staggerItem,
    ...(landed && { initial: false }),
    exit: "exit",
    layoutId,
    layout: active || "position",
    style: { borderRadius: 14 },
    transition: { layout: reduce ? instant : active ? morph : glide },
  } as const;
}

function AgentCard({
  agent,
  morph,
  edit,
  chat,
  remove,
}: {
  agent: ChatAgent;
  morph: Morph;
  edit(): void;
  chat(): void;
  remove(): void;
}) {
  const cardMotion = useCardMotion(morph);
  // Delete opens a confirmation that takes focus: the menu doesn't hand it
  // back to its trigger then.
  const removing = useRef(false);
  const avatar = useAvatarAsset(
    agent.staticAvatar ? agent.id : undefined,
    "static",
  );
  return (
    <MotionCard
      role="region"
      aria-label={agent.name}
      data-agent-id={agent.id}
      className="relative min-w-0 items-center gap-4 p-4 text-center"
      {...cardMotion}
    >
      {/* Out of flow, so the avatar sits where it would without the menu
          and the badge. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="absolute top-2 left-2"
            aria-label={`Actions for ${agent.name}`}
            data-agent-menu
          >
            <EllipsisVertical />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          onCloseAutoFocus={(event) => {
            if (removing.current) event.preventDefault();
            removing.current = false;
          }}
        >
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              removing.current = true;
              remove();
            }}
          >
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Badge variant="success" className="absolute top-3 right-3">
        Active
      </Badge>
      <AgentAvatar name={agent.name} color={agent.color} src={avatar} />
      <h2
        className="w-full truncate text-base leading-tight font-semibold"
        title={agent.name}
      >
        {agent.name}
      </h2>
      <div className="flex flex-wrap justify-center gap-1.5">
        <Badge variant="secondary">
          {agent.runtime ? runtimes[agent.runtime].label : "No runtime"}
        </Badge>
        <Badge variant="outline">
          {agent.effort
            ? agent.effort[0]?.toUpperCase() + agent.effort.slice(1)
            : "Default"}{" "}
          effort
        </Badge>
      </div>
      <div className="mt-auto grid w-full grid-cols-2 gap-2">
        <Button size="sm" variant="secondary" onClick={edit}>
          Edit
        </Button>
        <Button size="sm" data-chat onClick={chat}>
          <MessageSquare />
          Chat
        </Button>
      </div>
    </MotionCard>
  );
}

// The add card mirrors an agent card's structure with muted placeholders,
// so it lines up with its neighbours. The whole card is one button.
function AddCard({ add, morph }: { add(): void; morph: Morph }) {
  // Keyed by its layoutId: once the dialog has landed in a new agent's card,
  // a fresh add card fades in at the end. Inside the presence child, so the
  // old one leaves at once instead of holding its grid cell while it exits.
  return <AddCardBody key={morph.layoutId} add={add} morph={morph} />;
}

function AddCardBody({ add, morph }: { add(): void; morph: Morph }) {
  const cardMotion = useCardMotion(morph);
  return (
    <MotionCard
      className="border-dashed bg-transparent p-0 shadow-none"
      {...cardMotion}
    >
      <Button
        variant="ghost"
        className="h-full w-full flex-1 flex-col justify-start gap-4 rounded-[inherit] p-4 text-muted-foreground whitespace-normal hover:text-foreground"
        onClick={add}
        data-add-agent
      >
        <span
          className="grid size-20 shrink-0 place-items-center rounded-full border border-dashed bg-muted/40"
          aria-hidden="true"
        >
          <Plus className="size-6" />
        </span>
        <span className="text-base leading-tight font-semibold">Add agent</span>
        <span className="flex justify-center gap-1.5" aria-hidden="true">
          <Skeleton className="h-5 w-16 animate-none rounded-md bg-muted" />
          <Skeleton className="h-5 w-20 animate-none rounded-md bg-muted" />
        </span>
        <span
          className="mt-auto grid w-full grid-cols-2 gap-2"
          aria-hidden="true"
        >
          <Skeleton className="h-8 animate-none rounded-md bg-muted/70" />
          <Skeleton className="h-8 animate-none rounded-md bg-muted/70" />
        </span>
      </Button>
    </MotionCard>
  );
}

// Four columns only from 55rem, so cards stay at least 13rem wide and the
// Active badge clears the avatar. React picks the count (not a container
// query), so a column change re-renders and the cards glide to their places.
const columns = [
  "grid-cols-[minmax(0,16rem)]",
  "grid-cols-[repeat(2,minmax(0,16rem))]",
  "grid-cols-[repeat(3,minmax(0,16rem))]",
  "grid-cols-[repeat(4,minmax(0,16rem))]",
];
// Content widths in rem from which 2, 3 and 4 columns fit.
const breakpoints = [28, 42, 55];

// Undefined until measured (before the first paint), so the cards first
// appear in their real columns instead of gliding in from a single one.
function useColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState<number>();
  useLayoutEffect(() => {
    const element = ref.current!;
    const style = getComputedStyle(element);
    const rem = parseFloat(style.fontSize);
    const update = (width: number) =>
      setCount(1 + breakpoints.filter((min) => width / rem >= min).length);
    update(
      element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight),
    );
    const observer = new ResizeObserver(([entry]) =>
      update(entry!.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, count] as const;
}

export function AgentsGrid({
  agents,
  morph,
  add,
  edit,
  chat,
  remove,
}: {
  agents: ChatAgent[];
  /** The morph settings of an agent's card, or of the add card ("add"). */
  morph(id: string): Morph;
  add?: () => void;
  edit(agent: ChatAgent): void;
  chat(agent: ChatAgent): void;
  remove(agent: ChatAgent): void;
}) {
  const items = agents.length + (add ? 1 : 0);
  const [container, count] = useColumns();
  return (
    <div ref={container} className={cn("p-6", layer)}>
      {/* Columns never grow past 16rem and never outnumber the cards, so
          justify-center centres the occupied columns, not empty tracks. */}
      {count !== undefined && (
        <motion.div
          className={cn(
            "grid auto-rows-fr justify-center gap-4",
            columns[Math.max(Math.min(count, items), 1) - 1],
          )}
          variants={stagger}
          initial="hidden"
          animate="show"
        >
          <AnimatePresence>
            {agents.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                morph={morph(agent.id)}
                edit={() => edit(agent)}
                chat={() => chat(agent)}
                remove={() => remove(agent)}
              />
            ))}
            {add && <AddCard key="add" add={add} morph={morph("add")} />}
          </AnimatePresence>
        </motion.div>
      )}
    </div>
  );
}
