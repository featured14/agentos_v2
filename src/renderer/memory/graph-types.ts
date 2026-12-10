/* The contract between the Memory page and the lazily loaded Pixi scene
   (out/renderer/graph.js). Type-only on the page side, so the main bundle
   never pulls PixiJS in. */

export interface GraphNode {
  id: string;
  label: string;
  group: number;
  /** 0xRRGGBB */
  color: number;
}

export interface GraphGroup {
  label: string;
  color: number;
}

export interface GraphData {
  nodes: GraphNode[];
  groups: GraphGroup[];
  /** Pairs of node indexes. */
  links: [number, number][];
}

export interface GraphCallbacks {
  hover(id: string | undefined): void;
  select(id: string): void;
  /** WebGL went away; the page falls back to the list. */
  lost(): void;
}

export interface GraphHandle {
  setData(data: GraphData): void;
  /** Highlights the selection and its neighbours. */
  select(id: string | undefined): void;
  /** Dims everything outside the matches; undefined clears it. */
  highlight(ids: ReadonlySet<string> | undefined): void;
  zoom(factor: number): void;
  fit(): void;
  /** Brings a node into view, for keyboard navigation. */
  reveal(id: string): void;
  setMotion(enabled: boolean): void;
  /** Renders frames since mount; lets tests prove there is no idle repaint. */
  frames(): number;
  destroy(): void;
}

export interface GraphModule {
  mount(
    host: HTMLElement,
    callbacks: GraphCallbacks,
    reduceMotion: boolean,
  ): Promise<GraphHandle>;
}

declare global {
  interface Window {
    agentosGraph?: GraphModule;
  }
}
