import { describe, expect, it } from "vitest";
import {
  alphaMin,
  bounds,
  createLayout,
  nearest,
  reheat,
  settle,
  step,
} from "../src/renderer/memory/graph-layout";
import {
  defaultFilter,
  filterMemories,
  graphModel,
  matchedFields,
  moveTargets,
  ownerLabel,
  scopeLabel,
  scoreLabel,
} from "../src/renderer/memory/format";
import type { MemoryRecord } from "../src/shared/memory";

function record(fields: Partial<MemoryRecord> & { id: string }): MemoryRecord {
  return {
    rev: 1,
    title: "Title",
    content: "Content",
    kind: "fact",
    scope: "private",
    status: "active",
    pinned: false,
    tags: [],
    owner: { type: "agent", agentId: "mira" },
    via: "mira",
    writable: true,
    updated: "2026-12-01T00:00:00.000Z",
    confirmed: "2026-12-01T00:00:00.000Z",
    provenance: {
      author: "user",
      origin: "user_explicit",
      runtime: "app",
      model: "none",
      created: "2026-12-01T00:00:00.000Z",
    },
    links: [],
    recalled: { count: 0 },
    ...fields,
  };
}

/** A deterministic pseudo-random graph: n nodes in g groups, about 2n links. */
function graph(n: number, g: number) {
  const groups = Array.from({ length: n }, (_, i) => i % g);
  const links: [number, number][] = [];
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < n * 2; i++)
    links.push([Math.floor(next() * n), Math.floor(next() * n)]);
  return { groups, links };
}

describe("memory graph layout", () => {
  it("keeps a tick at 1,500 nodes and 3,000 links well inside a frame", () => {
    const { groups, links } = graph(1500, 4);
    const layout = createLayout(groups, 4, links);
    for (let i = 0; i < 5; i++) step(layout); // warm up the JIT
    const started = performance.now();
    const ticks = 30;
    for (let i = 0; i < ticks; i++) step(layout);
    const perTick = (performance.now() - started) / ticks;
    // A 60 Hz frame is 16.7 ms; the solver must leave most of it for drawing.
    expect(perTick).toBeLessThan(6);
  });

  it("settles, stops ticking and keeps groups apart", () => {
    const { groups, links } = graph(1500, 4);
    const layout = createLayout(groups, 4, links);
    settle(layout);
    expect(step(layout)).toBe(false);
    for (let i = 0; i < layout.count; i++) {
      expect(Number.isFinite(layout.x[i])).toBe(true);
      expect(Number.isFinite(layout.y[i])).toBe(true);
    }
    // Every node is nearer its own group's anchor than any other.
    let misplaced = 0;
    for (let i = 0; i < layout.count; i++) {
      const own = layout.group[i]!;
      const distance = (g: number) =>
        Math.hypot(
          layout.x[i]! - layout.anchors[g]!.x,
          layout.y[i]! - layout.anchors[g]!.y,
        );
      if (
        layout.anchors.some((_, g) => g !== own && distance(g) < distance(own))
      )
        misplaced++;
    }
    expect(misplaced / layout.count).toBeLessThan(0.02);
  });

  it("wakes on reheat, holds a dragged node and finds the nearest node", () => {
    const layout = createLayout([0, 0, 1], 2, [[0, 1]]);
    settle(layout);
    expect(layout.alpha).toBe(0);
    reheat(layout, 0.2);
    layout.held = 0;
    layout.x[0] = 500;
    layout.y[0] = 500;
    expect(step(layout)).toBe(true);
    expect([layout.x[0], layout.y[0]]).toEqual([500, 500]);
    expect(nearest(layout, 498, 501, 10)).toBe(0);
    expect(nearest(layout, 9999, 9999, 10)).toBe(-1);
    expect(layout.alpha).toBeGreaterThan(alphaMin);
    const box = bounds(layout);
    expect(box.maxX).toBe(500);
  });

  it("drops self links and links to missing nodes", () => {
    const layout = createLayout([0, 0], 1, [
      [0, 0],
      [0, 5],
      [1, 0],
    ]);
    expect(Array.from(layout.links)).toEqual([1, 0]);
  });
});

describe("memory display helpers", () => {
  const agents = [
    { id: "mira", name: "Mira", color: "Teal" },
    { id: "nico", name: "Nico", color: "Violet" },
  ];
  const memories = [
    record({
      id: "mem-00000001",
      title: "Reporting API",
      links: [{ id: "mem-00000002", type: "relates_to" }],
    }),
    record({
      id: "mem-00000002",
      title: "Shared rule",
      content: "Run the reporting checks",
      scope: "team-notes",
      owner: { type: "shared", scope: "team-notes" },
      links: [{ id: "mem-gone0000", type: "relates_to" }],
    }),
    record({
      id: "mem-00000003",
      owner: { type: "agent", agentId: "nico" },
      status: "obsolete",
      kind: "decision",
    }),
  ];

  it("filters by agent, shared, scope, kind, status and words", () => {
    const ids = (filter: Partial<typeof defaultFilter>) =>
      filterMemories(memories, { ...defaultFilter, ...filter }).map(
        (memory) => memory.id,
      );
    expect(ids({})).toEqual(["mem-00000001", "mem-00000002"]);
    expect(ids({ status: "any" })).toHaveLength(3);
    expect(ids({ who: "shared" })).toEqual(["mem-00000002"]);
    expect(ids({ who: "nico", status: "any" })).toEqual(["mem-00000003"]);
    expect(ids({ scope: "team-notes" })).toEqual(["mem-00000002"]);
    expect(ids({ kind: "decision", status: "obsolete" })).toEqual([
      "mem-00000003",
    ]);
    expect(ids({ query: "REPORTING" })).toEqual([
      "mem-00000001",
      "mem-00000002",
    ]);
    expect(ids({ query: "reporting checks" })).toEqual(["mem-00000002"]);
    expect(matchedFields(memories[1]!, "reporting rule")).toEqual([
      "title",
      "content",
    ]);
  });

  it("labels owners, scopes and scores", () => {
    expect(ownerLabel(memories[0]!, agents)).toBe("Mira · Private");
    expect(ownerLabel(memories[1]!, agents)).toBe("Shared · Team notes");
    expect(scopeLabel("private")).toBe("Private");
    expect(scoreLabel({ semantic: 0.913 })).toBe("0.91");
    expect(scoreLabel({ terms: 1 })).toBe("1 term");
    expect(scoreLabel({})).toBe("—");
  });

  it("offers moves the store allows: a private entry through its owner, a shared one through its writers", () => {
    const team = [
      {
        id: "mira",
        name: "Mira",
        grants: [
          { scope: "everyone", write: true },
          { scope: "notes", write: false },
        ],
      },
      {
        id: "nico",
        name: "Nico",
        grants: [{ scope: "everyone", write: true }],
      },
    ];
    const labels = (memory: Parameters<typeof moveTargets>[0]) =>
      moveTargets(memory, team).map(({ label, agentId, to }) => [
        label,
        agentId,
        to,
      ]);
    expect(labels(record({ id: "a" }))).toEqual([
      ["Shared · Everyone", "mira", "everyone"],
    ]);
    expect(labels(record({ id: "b", project: "p1" }))).toEqual([
      ["Mira · Private, every project", "mira", "private"],
      ["Shared · Everyone", "mira", "everyone"],
    ]);
    expect(
      labels(
        record({
          id: "c",
          scope: "everyone",
          owner: { type: "shared", scope: "everyone" },
        }),
      ),
    ).toEqual([
      ["Mira · Private", "mira", "private"],
      ["Nico · Private", "nico", "private"],
    ]);
    expect(
      labels(
        record({
          id: "d",
          scope: "notes",
          owner: { type: "shared", scope: "notes" },
        }),
      ),
    ).toEqual([]);
  });

  it("groups the graph by agent or scope and keeps only links inside the set", () => {
    const colour = (name?: string) => (name === "Teal" ? 1 : 2);
    const byAgent = graphModel(memories, agents, "agent", colour);
    expect(byAgent.groups).toEqual([
      { label: "Mira", color: 1 },
      { label: "Shared", color: 0x9ad6a9 },
      { label: "Nico", color: 2 },
    ]);
    expect(byAgent.nodes.map((node) => node.group)).toEqual([0, 1, 2]);
    expect(byAgent.links).toEqual([[0, 1]]);
    const byScope = graphModel(memories, agents, "scope", colour);
    expect(byScope.groups.map((group) => group.label)).toEqual([
      "Private",
      "Team notes",
    ]);
    expect(byScope.nodes.map((node) => node.group)).toEqual([0, 1, 0]);
  });
});
