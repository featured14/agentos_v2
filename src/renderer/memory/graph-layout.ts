/* A grouped force layout for the memory graph. Pure and DOM-free, so the
   Pixi scene and the unit tests share it. Work per tick is bounded: repulsion
   only looks at nodes in the neighbouring grid cells, with a cap per node. */

export interface Layout {
  count: number;
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  group: Int32Array;
  /** Pairs of node indexes. */
  links: Int32Array;
  anchors: { x: number; y: number; radius: number }[];
  /** Node held by a drag, or -1. */
  held: number;
  alpha: number;
}

/** Spacing between neighbouring nodes, in world units. */
export const spacing = 14;
const repelRadius = spacing * 1.6;
const neighbourCap = 24;
export const alphaMin = 0.004;
const alphaDecay = 0.035;
const velocityDecay = 0.55;

/** Group circles laid out in rows, each sized for its node count. */
export function anchorsFor(sizes: number[]) {
  const radii = sizes.map(
    (size) => Math.max(1, Math.sqrt(size)) * spacing * 0.62 + 30,
  );
  const columns = Math.max(1, Math.ceil(Math.sqrt(sizes.length)));
  const cell = 2 * Math.max(60, ...radii) + 80;
  return radii.map((radius, index) => ({
    x:
      (index % columns) * cell -
      ((Math.min(columns, sizes.length) - 1) * cell) / 2,
    y:
      Math.floor(index / columns) * cell -
      ((Math.ceil(sizes.length / columns) - 1) * cell) / 2,
    radius,
  }));
}

export function createLayout(
  groups: number[],
  groupCount: number,
  links: [number, number][],
): Layout {
  const count = groups.length;
  const sizes = new Array<number>(groupCount).fill(0);
  for (const group of groups) sizes[group] = (sizes[group] ?? 0) + 1;
  const anchors = anchorsFor(sizes);
  const layout: Layout = {
    count,
    x: new Float32Array(count),
    y: new Float32Array(count),
    vx: new Float32Array(count),
    vy: new Float32Array(count),
    group: Int32Array.from(groups),
    links: Int32Array.from(
      links.flatMap(([a, b]) =>
        a !== b && a >= 0 && b >= 0 && a < count && b < count ? [a, b] : [],
      ),
    ),
    anchors,
    held: -1,
    alpha: 1,
  };
  // Start on a sunflower spiral around each group's anchor: close to the
  // settled shape, so the layout calms down within a second.
  const placed = new Array<number>(groupCount).fill(0);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const g = groups[i]!;
    const k = placed[g]!++;
    const r = spacing * 0.62 * Math.sqrt(k + 0.5);
    layout.x[i] = anchors[g]!.x + r * Math.cos(k * golden);
    layout.y[i] = anchors[g]!.y + r * Math.sin(k * golden);
  }
  return layout;
}

/** One simulation tick. Returns false once the layout has settled. */
export function step(layout: Layout) {
  const { count, x, y, vx, vy, group, links, anchors } = layout;
  if (layout.alpha < alphaMin && layout.held < 0) return false;
  const alpha = Math.max(layout.alpha, alphaMin);
  // Pull towards the group anchor, stronger outside the group's circle.
  for (let i = 0; i < count; i++) {
    const anchor = anchors[group[i]!]!;
    const dx = anchor.x - x[i]!;
    const dy = anchor.y - y[i]!;
    const outside = Math.hypot(dx, dy) > anchor.radius ? 0.06 : 0.012;
    vx[i] = vx[i]! + dx * outside * alpha;
    vy[i] = vy[i]! + dy * outside * alpha;
  }
  // Links act as springs.
  for (let l = 0; l < links.length; l += 2) {
    const a = links[l]!;
    const b = links[l + 1]!;
    const dx = x[b]! - x[a]!;
    const dy = y[b]! - y[a]!;
    const distance = Math.hypot(dx, dy) || 1;
    const rest = group[a] === group[b] ? spacing * 2 : spacing * 8;
    const force = ((distance - rest) / distance) * 0.04 * alpha;
    vx[a] = vx[a]! + dx * force;
    vy[a] = vy[a]! + dy * force;
    vx[b] = vx[b]! - dx * force;
    vy[b] = vy[b]! - dy * force;
  }
  // Short-range repulsion through a uniform grid.
  const cells = new Map<number, number[]>();
  const key = (cx: number, cy: number) => (cx + 32768) * 65536 + (cy + 32768);
  for (let i = 0; i < count; i++) {
    const k = key(
      Math.floor(x[i]! / repelRadius),
      Math.floor(y[i]! / repelRadius),
    );
    const cell = cells.get(k);
    if (cell) cell.push(i);
    else cells.set(k, [i]);
  }
  for (let i = 0; i < count; i++) {
    const cx = Math.floor(x[i]! / repelRadius);
    const cy = Math.floor(y[i]! / repelRadius);
    let seen = 0;
    for (let ox = -1; ox <= 1 && seen < neighbourCap; ox++)
      for (let oy = -1; oy <= 1 && seen < neighbourCap; oy++) {
        const cell = cells.get(key(cx + ox, cy + oy));
        if (!cell) continue;
        for (const j of cell) {
          if (j <= i) continue;
          if (++seen > neighbourCap) break;
          let dx = x[i]! - x[j]!;
          let dy = y[i]! - y[j]!;
          let distance = Math.hypot(dx, dy);
          if (distance >= repelRadius) continue;
          if (distance < 0.01) {
            // Coincident nodes: separate them deterministically.
            dx = ((i * 7919) % 13) - 6 || 1;
            dy = ((j * 104729) % 13) - 6 || 1;
            distance = Math.hypot(dx, dy);
          }
          const push =
            ((repelRadius - distance) / distance) * 0.5 * Math.max(alpha, 0.05);
          vx[i] = vx[i]! + dx * push;
          vy[i] = vy[i]! + dy * push;
          vx[j] = vx[j]! - dx * push;
          vy[j] = vy[j]! - dy * push;
        }
      }
  }
  for (let i = 0; i < count; i++) {
    if (i === layout.held) {
      vx[i] = 0;
      vy[i] = 0;
      continue;
    }
    vx[i] = vx[i]! * velocityDecay;
    vy[i] = vy[i]! * velocityDecay;
    x[i] = x[i]! + vx[i]!;
    y[i] = y[i]! + vy[i]!;
  }
  layout.alpha *= 1 - alphaDecay;
  return true;
}

/** Wakes the simulation, for a drag or new data. */
export function reheat(layout: Layout, alpha = 0.3) {
  layout.alpha = Math.max(layout.alpha, alpha);
}

/** Runs the layout to rest without animating (Reduce Motion). */
export function settle(layout: Layout, maxTicks = 300) {
  for (let tick = 0; tick < maxTicks && step(layout); tick++);
  layout.alpha = 0;
}

/** The world-space box around every node. */
export function bounds(layout: Layout) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < layout.count; i++) {
    minX = Math.min(minX, layout.x[i]!);
    maxX = Math.max(maxX, layout.x[i]!);
    minY = Math.min(minY, layout.y[i]!);
    maxY = Math.max(maxY, layout.y[i]!);
  }
  return layout.count
    ? { minX, minY, maxX, maxY }
    : { minX: -100, minY: -100, maxX: 100, maxY: 100 };
}

/** The nearest node within `radius` of a world point, or -1. */
export function nearest(
  layout: Layout,
  px: number,
  py: number,
  radius: number,
) {
  let best = -1;
  let bestDistance = radius;
  for (let i = 0; i < layout.count; i++) {
    const distance = Math.hypot(layout.x[i]! - px, layout.y[i]! - py);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}
