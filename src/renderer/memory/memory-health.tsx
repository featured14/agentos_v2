import { useMemoryView } from "./api";
import { kindLabel, scopeLabel } from "./format";
import { Dot, Metric } from "./parts";

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export function MemoryHealth() {
  const view = useMemoryView({ kind: "health" });
  const health = view.data;
  if (view.status === "error")
    return (
      <p role="alert" className="text-sm text-destructive">
        Memory health is unavailable.
      </p>
    );
  if (!health)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading memory health…
      </p>
    );
  const { recall, engine } = health;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
        <Metric
          label="Memories"
          value={health.total}
          detail={`Active across all stores · ${health.obsolete} obsolete`}
        />
        <Metric
          label="Recalls logged"
          value={recall.turns}
          detail={`${recall.injected} memories injected`}
        />
        <Metric
          label="Recall latency"
          value={recall.p95 === undefined ? "—" : `${recall.p95} ms`}
          detail={`p95 · 400 ms budget · ${recall.timeouts} semantic ${recall.timeouts === 1 ? "timeout" : "timeouts"}`}
        />
        <Metric
          label="Embedder RAM"
          value={engine.rss ? megabytes(engine.rss) : "—"}
          detail={
            engine.rss
              ? "Helper RSS after the last query"
              : engine.embedder
                ? "Not started yet"
                : "No embedder"
          }
        />
      </div>
      <div className="grid gap-4 min-[900px]:grid-cols-2">
        <section
          aria-label="Engine"
          className="flex flex-col gap-3 rounded-xl border bg-card p-5"
        >
          <h2 className="text-lg">Engine</h2>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Embedder</dt>
            <dd className="text-right">
              {engine.embedder ?? "None · keyword search only"}
            </dd>
            <dt className="text-muted-foreground">Index</dt>
            <dd className="text-right">
              {engine.embedder ? "FTS5 and vectors" : "FTS5"}
            </dd>
            <dt className="text-muted-foreground">Recall budget</dt>
            <dd className="text-right">400 ms · 5 items · ~700 tokens</dd>
            <dt className="text-muted-foreground">Average injected tokens</dt>
            <dd className="text-right">{recall.tokens ?? "—"}</dd>
          </dl>
          <p className="text-xs text-muted-foreground">
            Distillation, nightly consolidation and import arrive in a later
            milestone.
          </p>
        </section>
        <section
          aria-label="Counts"
          className="flex flex-col gap-3 rounded-xl border bg-card p-5"
        >
          <h2 className="text-lg">Counts</h2>
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 text-sm">
            {health.agents.map((agent) => (
              <div key={agent.id} className="contents">
                <dt className="flex items-center gap-2 text-muted-foreground">
                  <Dot color={agent.color} /> {agent.name} · Private
                </dt>
                <dd className="text-right tabular-nums">{agent.count}</dd>
              </div>
            ))}
            {health.shared.map((scope) => (
              <div key={scope.scope} className="contents">
                <dt className="flex items-center gap-2 text-muted-foreground">
                  <Dot color="#9ad6a9" /> Shared · {scopeLabel(scope.scope)}
                </dt>
                <dd className="text-right tabular-nums">{scope.count}</dd>
              </div>
            ))}
          </dl>
          {health.kinds.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {health.kinds
                .map((kind) => `${kindLabel(kind.kind)} ${kind.count}`)
                .join(" · ")}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
