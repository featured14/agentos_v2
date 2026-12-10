/* The PixiJS memory graph. Built as its own bundle (out/renderer/graph.js)
   and loaded only when the Graph view opens. Pixi's CSP-safe shader path
   (unsafe-eval module) keeps script-src 'self' intact; labels are DOM nodes
   positioned through the style API, which style-src 'self' allows.
   The paint loop runs only while the layout moves, a drag or pan is in
   progress, or the camera changes: an idle graph paints nothing. */
import "pixi.js/unsafe-eval";
import "pixi.js/graphics";
import {
  autoDetectRenderer,
  Container,
  Graphics,
  Sprite,
  type Texture,
} from "pixi.js";
import {
  bounds,
  createLayout,
  nearest,
  reheat,
  settle,
  step,
  type Layout,
} from "./graph-layout";
import type {
  GraphCallbacks,
  GraphData,
  GraphHandle,
  GraphModule,
} from "./graph-types";

const nodeRadius = 4.5;
const minScale = 0.08;
const maxScale = 6;
/** Above this zoom, nodes near the centre get labels. */
const labelZoom = 1.7;
const maxLabels = 24;
/** At overview with many links, draw a sample of them. */
const edgeBudget = 1500;

const groupChip =
  "pointer-events-none absolute top-0 left-0 flex items-center gap-1.5 rounded-md border bg-popover/90 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-popover-foreground";
const nodeLabel =
  "pointer-events-none absolute top-0 left-0 max-w-56 truncate rounded-md border bg-popover/90 px-1.5 py-0.5 text-[11px] text-popover-foreground";

async function mount(
  host: HTMLElement,
  callbacks: GraphCallbacks,
  reduceMotion: boolean,
): Promise<GraphHandle> {
  const canvas = document.createElement("canvas");
  canvas.className =
    "absolute inset-0 size-full touch-none outline-none focus-visible:outline-2 focus-visible:outline-ring";
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    "Memory graph. Drag to pan, scroll or press plus and minus to zoom, arrow keys to pan.",
  );
  const overlay = document.createElement("div");
  overlay.className = "pointer-events-none absolute inset-0 overflow-hidden";
  overlay.setAttribute("aria-hidden", "true");
  host.append(canvas, overlay);
  let lost = false;
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    lost = true;
    callbacks.lost();
  });

  const renderer = await autoDetectRenderer({
    preference: "webgl",
    canvas,
    width: Math.max(1, host.clientWidth),
    height: Math.max(1, host.clientHeight),
    resolution: Math.min(2, devicePixelRatio || 1),
    antialias: true,
    backgroundAlpha: 0,
    skipExtensionImports: true,
  });
  const dot = new Graphics().circle(0, 0, 16).fill(0xffffff);
  const texture: Texture = renderer.generateTexture({
    target: dot,
    resolution: 2,
    antialias: true,
  });
  dot.destroy();
  const stage = new Container();
  const world = new Container();
  const edges = new Graphics();
  const nodes = new Container();
  const rings = new Graphics();
  world.addChild(edges, nodes, rings);
  stage.addChild(world);

  let data: GraphData = { nodes: [], groups: [], links: [] };
  let layout: Layout = createLayout([], 0, []);
  const sprites: Sprite[] = [];
  let index = new Map<string, number>();
  let neighbours = new Set<number>();
  let selected = -1;
  let hovered = -1;
  let matches: Set<number> | undefined;
  let motion = !reduceMotion;
  let reduce = reduceMotion;
  let frames = 0;
  let fitted = false;
  const groupLabels: HTMLDivElement[] = [];
  const labelPool: HTMLDivElement[] = [];

  const scale = () => world.scale.x;
  const toWorld = (sx: number, sy: number) => ({
    x: (sx - world.position.x) / scale(),
    y: (sy - world.position.y) / scale(),
  });

  let raf = 0;
  const wake = () => {
    if (!raf && !lost) raf = requestAnimationFrame(frame);
  };
  function frame() {
    raf = 0;
    const moving = motion && !reduce && step(layout);
    draw();
    if (moving) wake();
  }

  function view() {
    const s = scale();
    const margin = 40 / s;
    const a = toWorld(0, 0);
    return {
      minX: a.x - margin,
      minY: a.y - margin,
      maxX: a.x + renderer.screen.width / s + margin,
      maxY: a.y + renderer.screen.height / s + margin,
    };
  }

  function draw() {
    if (lost) return;
    const s = scale();
    const box = view();
    const inView = (i: number) =>
      layout.x[i]! >= box.minX &&
      layout.x[i]! <= box.maxX &&
      layout.y[i]! >= box.minY &&
      layout.y[i]! <= box.maxY;
    const focus = selected >= 0 || !!matches;
    for (let i = 0; i < sprites.length; i++) {
      const sprite = sprites[i]!;
      sprite.visible = inView(i);
      if (!sprite.visible) continue;
      sprite.position.set(layout.x[i]!, layout.y[i]!);
      const lit =
        !focus ||
        i === selected ||
        neighbours.has(i) ||
        (matches?.has(i) ?? false);
      sprite.alpha = lit ? 1 : 0.18;
      const r = (i === selected || i === hovered ? 1.6 : 1) * nodeRadius;
      sprite.scale.set(Math.max(r, 2.2 / s) / 16);
    }
    edges.clear();
    const links = layout.links;
    const total = links.length / 2;
    const stride =
      s < 0.6 && total > edgeBudget ? Math.ceil(total / edgeBudget) : 1;
    for (let l = 0; l < total; l += stride) {
      const a = links[l * 2]!;
      const b = links[l * 2 + 1]!;
      if (!inView(a) && !inView(b)) continue;
      edges
        .moveTo(layout.x[a]!, layout.y[a]!)
        .lineTo(layout.x[b]!, layout.y[b]!);
    }
    edges.stroke({ width: 1 / s, color: 0x8b98a6, alpha: focus ? 0.12 : 0.3 });
    if (selected >= 0) {
      for (let l = 0; l < total; l++) {
        const a = links[l * 2]!;
        const b = links[l * 2 + 1]!;
        if (a !== selected && b !== selected) continue;
        edges
          .moveTo(layout.x[a]!, layout.y[a]!)
          .lineTo(layout.x[b]!, layout.y[b]!);
      }
      edges.stroke({ width: 1.5 / s, color: 0xedf1f4, alpha: 0.7 });
    }
    rings.clear();
    if (selected >= 0)
      rings
        .circle(layout.x[selected]!, layout.y[selected]!, nodeRadius * 2.6)
        .stroke({ width: 2 / s, color: 0xedf1f4, alpha: 0.9 });
    labels(inView);
    renderer.render(stage);
    frames++;
    canvas.dataset.frames = String(frames);
  }

  function place(element: HTMLElement, wx: number, wy: number, dy: number) {
    const sx = wx * scale() + world.position.x;
    const sy = wy * scale() + world.position.y;
    element.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy + dy)}px) translate(-50%, -100%)`;
  }

  function labels(inView: (i: number) => boolean) {
    // Each group's chip sits just above its topmost node.
    const top = new Float32Array(data.groups.length).fill(Infinity);
    for (let i = 0; i < layout.count; i++) {
      const g = layout.group[i]!;
      top[g] = Math.min(top[g]!, layout.y[i]!);
    }
    data.groups.forEach((_, g) => {
      const element = groupLabels[g]!;
      const anchor = layout.anchors[g];
      if (!anchor || top[g] === Infinity) return;
      place(element, anchor.x, top[g]!, -nodeRadius * scale() - 8);
    });
    const shown: number[] = [];
    for (const i of [selected, hovered])
      if (i >= 0 && !shown.includes(i)) shown.push(i);
    if (scale() >= labelZoom) {
      const centre = toWorld(
        renderer.screen.width / 2,
        renderer.screen.height / 2,
      );
      const near: [number, number][] = [];
      for (let i = 0; i < layout.count; i++)
        if (inView(i) && !shown.includes(i))
          near.push([
            i,
            Math.hypot(layout.x[i]! - centre.x, layout.y[i]! - centre.y),
          ]);
      near.sort((a, b) => a[1] - b[1]);
      for (const [i] of near.slice(0, maxLabels - shown.length)) shown.push(i);
    }
    while (labelPool.length < shown.length) {
      const element = document.createElement("div");
      element.className = nodeLabel;
      overlay.append(element);
      labelPool.push(element);
    }
    labelPool.forEach((element, k) => {
      const i = shown[k];
      element.hidden = i === undefined;
      if (i === undefined) return;
      element.textContent = data.nodes[i]?.label ?? "";
      place(element, layout.x[i]!, layout.y[i]!, -nodeRadius * scale() - 6);
    });
  }

  function fit() {
    const box = bounds(layout);
    const width = box.maxX - box.minX + 120;
    const height = box.maxY - box.minY + 160;
    const s = Math.min(
      maxScale,
      Math.max(
        minScale,
        Math.min(
          renderer.screen.width / width,
          renderer.screen.height / height,
        ),
      ),
    );
    world.scale.set(s);
    world.position.set(
      renderer.screen.width / 2 - ((box.minX + box.maxX) / 2) * s,
      renderer.screen.height / 2 - ((box.minY + box.maxY) / 2) * s + 10,
    );
    wake();
  }

  function zoomAt(factor: number, sx: number, sy: number) {
    const before = toWorld(sx, sy);
    const s = Math.min(maxScale, Math.max(minScale, scale() * factor));
    world.scale.set(s);
    world.position.set(sx - before.x * s, sy - before.y * s);
    wake();
  }

  function pan(dx: number, dy: number) {
    world.position.set(world.position.x + dx, world.position.y + dy);
    wake();
  }

  function hit(sx: number, sy: number) {
    const p = toWorld(sx, sy);
    return nearest(layout, p.x, p.y, Math.max(nodeRadius * 2, 10 / scale()));
  }

  let pointer:
    | { id: number; x: number; y: number; node: number; moved: boolean }
    | undefined;
  const local = (event: PointerEvent | WheelEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const p = local(event);
    canvas.setPointerCapture(event.pointerId);
    pointer = { id: event.pointerId, ...p, node: hit(p.x, p.y), moved: false };
    if (pointer.node >= 0) layout.held = pointer.node;
  });
  canvas.addEventListener("pointermove", (event) => {
    const p = local(event);
    if (pointer?.id === event.pointerId) {
      const dx = p.x - pointer.x;
      const dy = p.y - pointer.y;
      if (!pointer.moved && Math.hypot(dx, dy) < 3) return;
      pointer.moved = true;
      if (pointer.node >= 0) {
        const w = toWorld(p.x, p.y);
        layout.x[pointer.node] = w.x;
        layout.y[pointer.node] = w.y;
        if (motion && !reduce) reheat(layout, 0.12);
        wake();
      } else {
        pan(dx, dy);
      }
      pointer.x = p.x;
      pointer.y = p.y;
      return;
    }
    const next = hit(p.x, p.y);
    if (next !== hovered) {
      hovered = next;
      canvas.style.cursor = next >= 0 ? "pointer" : "grab";
      callbacks.hover(next >= 0 ? data.nodes[next]?.id : undefined);
      wake();
    }
  });
  const release = (event: PointerEvent) => {
    if (pointer?.id !== event.pointerId) return;
    const { node, moved } = pointer;
    pointer = undefined;
    layout.held = -1;
    if (!moved && node >= 0) {
      const id = data.nodes[node]?.id;
      if (id) callbacks.select(id);
    }
    wake();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => {
    if (pointer || hovered < 0) return;
    hovered = -1;
    callbacks.hover(undefined);
    wake();
  });
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const p = local(event);
      zoomAt(Math.exp(-event.deltaY * 0.0015), p.x, p.y);
    },
    { passive: false },
  );
  canvas.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 120 : 40;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const move = moves[event.key];
    if (move) pan(...move);
    else if (event.key === "+" || event.key === "=")
      zoomAt(1.25, renderer.screen.width / 2, renderer.screen.height / 2);
    else if (event.key === "-")
      zoomAt(0.8, renderer.screen.width / 2, renderer.screen.height / 2);
    else if (event.key === "0") fit();
    else return;
    event.preventDefault();
  });
  const resize = new ResizeObserver(() => {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    if (width === renderer.screen.width && height === renderer.screen.height)
      return;
    renderer.resize(width, height);
    if (!fitted && layout.count) {
      fitted = true;
      fit();
    }
    wake();
  });
  resize.observe(host);

  function updateNeighbours() {
    neighbours = new Set();
    if (selected < 0) return;
    const links = layout.links;
    for (let l = 0; l < links.length; l += 2) {
      if (links[l] === selected) neighbours.add(links[l + 1]!);
      if (links[l + 1] === selected) neighbours.add(links[l]!);
    }
  }

  return {
    setData(next) {
      const selectedId = selected >= 0 ? data.nodes[selected]?.id : undefined;
      const draggedId =
        pointer && pointer.node >= 0 ? data.nodes[pointer.node]?.id : undefined;
      const regrouped =
        next.groups.length !== data.groups.length ||
        next.groups.some((group, g) => group.label !== data.groups[g]?.label);
      // A refresh keeps the nodes that stayed in their group where they
      // are, so background updates don't restart the layout.
      const key = (graph: GraphData, i: number) => {
        const node = graph.nodes[i]!;
        return `${node.id}|${graph.groups[node.group]?.label}`;
      };
      const before = new Map(data.nodes.map((_, i) => [key(data, i), i]));
      const old = layout;
      data = next;
      index = new Map(next.nodes.map((node, i) => [node.id, i]));
      layout = createLayout(
        next.nodes.map((node) => node.group),
        next.groups.length,
        next.links,
      );
      let kept = 0;
      next.nodes.forEach((_, i) => {
        const j = before.get(key(next, i));
        if (j === undefined) return;
        layout.x[i] = old.x[j]!;
        layout.y[i] = old.y[j]!;
        kept++;
      });
      if (kept && kept === next.nodes.length) layout.alpha = old.alpha;
      else if (kept) layout.alpha = 0.3;
      if (reduce || !motion) settle(layout);
      for (const sprite of sprites.splice(next.nodes.length)) sprite.destroy();
      next.nodes.forEach((node, i) => {
        let sprite = sprites[i];
        if (!sprite) {
          sprite = new Sprite(texture);
          sprite.anchor.set(0.5);
          nodes.addChild(sprite);
          sprites.push(sprite);
        }
        sprite.tint = node.color;
      });
      for (const element of groupLabels.splice(0)) element.remove();
      next.groups.forEach((group, g) => {
        const element = document.createElement("div");
        element.className = groupChip;
        const swatch = document.createElement("span");
        swatch.className = "size-2 rounded-full";
        swatch.style.backgroundColor = `#${group.color.toString(16).padStart(6, "0")}`;
        const count = next.nodes.filter((node) => node.group === g).length;
        element.append(swatch, `${group.label} ${count}`);
        overlay.append(element);
        groupLabels.push(element);
      });
      selected = selectedId ? (index.get(selectedId) ?? -1) : -1;
      // A drag keeps holding the same memory, wherever it moved in the data.
      if (pointer && pointer.node >= 0) {
        pointer.node = draggedId ? (index.get(draggedId) ?? -1) : -1;
        layout.held = pointer.node;
      }
      hovered = -1;
      updateNeighbours();
      if (matches) matches = new Set();
      if (!fitted || regrouped) {
        fitted = renderer.screen.width > 1;
        fit();
      } else wake();
    },
    select(id) {
      selected = id ? (index.get(id) ?? -1) : -1;
      updateNeighbours();
      wake();
    },
    highlight(ids) {
      matches = ids
        ? new Set([...ids].flatMap((id) => index.get(id) ?? []))
        : undefined;
      wake();
    },
    zoom(factor) {
      zoomAt(factor, renderer.screen.width / 2, renderer.screen.height / 2);
    },
    fit,
    reveal(id) {
      const i = index.get(id);
      if (i === undefined) return;
      const s = Math.max(scale(), labelZoom);
      world.scale.set(s);
      world.position.set(
        renderer.screen.width / 2 - layout.x[i]! * s,
        renderer.screen.height / 2 - layout.y[i]! * s,
      );
      wake();
    },
    setMotion(enabled) {
      motion = enabled;
      if (enabled && !reduce) {
        reheat(layout, 0.2);
        wake();
      }
    },
    frames: () => frames,
    destroy() {
      cancelAnimationFrame(raf);
      raf = 0;
      lost = true;
      resize.disconnect();
      stage.destroy({ children: true });
      texture.destroy(true);
      renderer.destroy();
      canvas.remove();
      overlay.remove();
      reduce = true;
    },
  };
}

const graph: GraphModule = { mount };
window.agentosGraph = graph;
