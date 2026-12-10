import { useLayoutEffect, useRef, useState } from "react";
import { MessageSquare, Plus } from "lucide-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { runtimes } from "../shared/runtimes";
import type { ChatAgent } from "../shared/shell";
import { useAvatarAsset } from "./avatar-asset";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import {
  glide,
  instant,
  stagger,
  staggerItem,
  useReduceMotion,
} from "./lib/motion";
import { cn } from "./lib/utils";
import { Button } from "./ui/controls";
import { AgentAvatar } from "./ui/feedback";

const MotionCard = motion.create(Card);
// Cards fade up one after another and glide to a new place when the grid
// changes; "position" keeps the text crisp (no scale correction). A card
// that is leaving goes inert, so its buttons can't be used while it fades.
function useCardMotion() {
  const present = useIsPresent();
  const reduce = useReduceMotion();
  return {
    inert: !present,
    variants: staggerItem,
    exit: "exit",
    layout: "position",
    transition: { layout: reduce ? instant : glide },
  } as const;
}

function AgentCard({
  agent,
  edit,
  chat,
}: {
  agent: ChatAgent;
  edit(): void;
  chat(): void;
}) {
  const cardMotion = useCardMotion();
  const avatar = useAvatarAsset(
    agent.staticAvatar ? agent.id : undefined,
    "static",
  );
  return (
    <MotionCard
      role="region"
      aria-label={agent.name}
      className="relative min-w-0 items-center gap-4 p-4 text-center"
      {...cardMotion}
    >
      {/* Out of flow, so the avatar sits where it would without the badge. */}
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
        <Button size="sm" onClick={chat}>
          <MessageSquare />
          Chat
        </Button>
      </div>
    </MotionCard>
  );
}

function AddCard({ add }: { add(): void }) {
  const cardMotion = useCardMotion();
  return (
    <MotionCard
      className="border-dashed bg-transparent p-0 shadow-none"
      {...cardMotion}
    >
      <Button
        variant="ghost"
        className="h-full w-full flex-1 flex-col justify-start gap-4 rounded-xl p-4 text-muted-foreground hover:text-foreground"
        onClick={add}
      >
        <span
          className="grid size-20 place-items-center rounded-full border border-dashed bg-muted/40"
          aria-hidden="true"
        >
          <Plus className="size-6" />
        </span>
        <span className="text-sm font-medium">Add agent</span>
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
  add,
  edit,
  chat,
}: {
  agents: ChatAgent[];
  add?: () => void;
  edit(agent: ChatAgent): void;
  chat(agent: ChatAgent): void;
}) {
  const items = agents.length + (add ? 1 : 0);
  const [container, count] = useColumns();
  return (
    <div ref={container} className="p-6">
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
                edit={() => edit(agent)}
                chat={() => chat(agent)}
              />
            ))}
            {add && <AddCard key="add" add={add} />}
          </AnimatePresence>
        </motion.div>
      )}
    </div>
  );
}
