import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Minus,
  Plus,
  TriangleAlert,
} from "lucide-react";
import type { MemoryAgentSummary, MemoryRecord } from "../../shared/memory";
import { Button, IconButton } from "../ui/controls";
import { agentColour, Notice } from "../ui/feedback";
import { useReduceMotion } from "../lib/motion";
import { graphModel } from "./format";
import type { GraphHandle, GraphModule } from "./graph-types";
import { Picker } from "./parts";

let loading: Promise<GraphModule> | undefined;
/** Loads the PixiJS bundle once, on first use. A script element from the
 *  app's own origin is what script-src 'self' allows. */
export function loadGraph() {
  loading ??= new Promise<GraphModule>((resolve, reject) => {
    if (window.agentosGraph) return resolve(window.agentosGraph);
    const script = document.createElement("script");
    script.src = "./graph.js";
    script.onload = () =>
      window.agentosGraph
        ? resolve(window.agentosGraph)
        : reject(new Error("Graph module missing"));
    script.onerror = () => {
      loading = undefined;
      reject(new Error("Graph module failed to load"));
    };
    document.head.append(script);
  });
  return loading;
}

const hex = (color?: string) => {
  const value = agentColour(color);
  return value && /^#[0-9a-f]{6}$/i.test(value)
    ? parseInt(value.slice(1), 16)
    : 0x55d9e2;
};

const pageSize = 32;

export function MemoryGraph({
  memories,
  matches,
  agents,
  selected,
  select,
  fallback,
}: {
  memories: MemoryRecord[];
  /** Search matches to highlight; undefined when there is no search. */
  matches?: MemoryRecord[];
  agents: MemoryAgentSummary[];
  selected?: string;
  select(id: string): void;
  fallback(): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<GraphHandle>();
  const [state, setState] = useState<"loading" | "ready" | "error" | "lost">(
    "loading",
  );
  const [groupBy, setGroupBy] = useState<"agent" | "scope">("agent");
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState<string>();
  const reduce = useReduceMotion();
  const selectRef = useRef(select);
  selectRef.current = select;

  useEffect(() => {
    let live = true;
    let mounted: GraphHandle | undefined;
    loadGraph()
      .then((module) =>
        module.mount(
          host.current!,
          {
            hover: (id) => live && setHovered(id),
            select: (id) => live && selectRef.current(id),
            lost: () => live && setState("lost"),
          },
          reduce,
        ),
      )
      .then(
        (value) => {
          mounted = value;
          if (!live) return value.destroy();
          setHandle(value);
          setState((current) => (current === "lost" ? current : "ready"));
        },
        () => live && setState("error"),
      );
    return () => {
      live = false;
      mounted?.destroy();
    };
    // Mounted once; Reduce Motion changes reach it through setMotion below.
  }, []);

  const model = useMemo(
    () => graphModel(memories, agents, groupBy, hex),
    [memories, agents, groupBy],
  );
  useEffect(() => handle?.setData(model), [handle, model]);
  useEffect(() => handle?.select(selected), [handle, selected, model]);
  const matchIds = useMemo(
    () => (matches ? new Set(matches.map((memory) => memory.id)) : undefined),
    [matches],
  );
  useEffect(() => handle?.highlight(matchIds), [handle, matchIds, model]);
  useEffect(
    () => handle?.setMotion(!paused && !reduce),
    [handle, paused, reduce],
  );

  // A keyboard path to every node: page through the results and inspect one.
  const results = matches ?? memories;
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const [page, setPage] = useState(0);
  const [pick, setPick] = useState<string>();
  useEffect(() => setPage(0), [results]);
  const pageItems = results.slice(page * pageSize, (page + 1) * pageSize);
  const picked = pageItems.find((memory) => memory.id === pick) ?? pageItems[0];
  const hoveredTitle = memories.find((memory) => memory.id === hovered)?.title;

  return (
    <section
      aria-label="Memory connections"
      className="flex flex-col overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div>
          <h2 className="text-lg">Memory connections</h2>
          <p className="text-sm text-muted-foreground">
            Follow a thread. Zoom in to see individual memories.
          </p>
        </div>
        <div role="group" aria-label="Group the graph" className="flex gap-1">
          {(["agent", "scope"] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={groupBy === value ? "secondary" : "ghost"}
              aria-pressed={groupBy === value}
              onClick={() => setGroupBy(value)}
            >
              By {value}
            </Button>
          ))}
        </div>
      </header>
      <div
        ref={host}
        data-graph-state={state}
        className="relative h-[clamp(320px,55vh,620px)] cursor-grab bg-background"
      >
        {state === "loading" && (
          <p
            role="status"
            className="absolute inset-0 m-auto h-fit text-center text-sm text-muted-foreground"
          >
            Loading the graph…
          </p>
        )}
        {(state === "error" || state === "lost") && (
          <div className="absolute inset-x-4 top-4">
            <Notice icon={<TriangleAlert />} tone="warning" alert>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p>
                  {state === "lost"
                    ? "The graph lost its GPU context."
                    : "The graph could not start on this display."}{" "}
                  The list still shows every memory.
                </p>
                <Button variant="outline" size="sm" onClick={fallback}>
                  Show the list
                </Button>
              </div>
            </Notice>
          </div>
        )}
      </div>
      <footer className="flex flex-col gap-3 border-t px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {memories.length} {memories.length === 1 ? "memory" : "memories"}
            {matches ? ` · ${matches.length} matching` : ""}
            {hoveredTitle ? ` · ${hoveredTitle}` : ""}
          </p>
          <div className="flex gap-2">
            <IconButton
              aria-label="Zoom out"
              icon={<Minus />}
              variant="outline"
              onClick={() => handle?.zoom(0.8)}
            />
            <IconButton
              aria-label="Zoom in"
              icon={<Plus />}
              variant="outline"
              onClick={() => handle?.zoom(1.25)}
            />
            <Button variant="outline" size="sm" onClick={() => handle?.fit()}>
              Fit
            </Button>
            {!reduce && (
              <Button
                variant="outline"
                size="sm"
                aria-pressed={paused}
                onClick={() => setPaused(!paused)}
              >
                {paused ? "Resume motion" : "Pause motion"}
              </Button>
            )}
          </div>
        </div>
        {pageItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Picker
              label="Memory to inspect"
              className="max-w-[min(100%,420px)]"
              value={picked?.id ?? ""}
              onChange={setPick}
              options={pageItems.map((memory) => ({
                value: memory.id,
                label: memory.title,
              }))}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!picked}
              onClick={() => {
                if (!picked) return;
                handle?.reveal(picked.id);
                select(picked.id);
              }}
            >
              Inspect
            </Button>
            <IconButton
              aria-label="Previous page"
              icon={<ArrowLeft />}
              variant="outline"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            />
            <span className="text-sm tabular-nums">
              {page + 1} / {pages}
            </span>
            <IconButton
              aria-label="Next page"
              icon={<ArrowRight />}
              variant="outline"
              disabled={page >= pages - 1}
              onClick={() => setPage(page + 1)}
            />
          </div>
        )}
      </footer>
    </section>
  );
}
