import type { CheckProvider } from "./startup";
import type { ModuleHealth } from "../shared/status";

export interface Manifest {
  id: string;
  version: string;
  dependencies: readonly string[];
  provides: readonly string[];
  requires: readonly string[];
}

export interface Module {
  start(): void | Promise<void>;
  /** Idempotent. A failing start must roll back its own partial work. */
  stop(): void | Promise<void>;
  health(): Exclude<ModuleHealth, "offline">;
}

export interface Definition {
  manifest: Manifest;
  checks?: readonly CheckProvider[];
  load(): Module | Promise<Module>;
}

export class ModuleRegistry {
  private definitions = new Map<string, Definition>();
  private loaded = new Map<string, Module>();

  constructor(definitions: Definition[]) {
    for (const definition of definitions) {
      const { id } = definition.manifest;
      if (this.definitions.has(id)) throw new Error(`Duplicate module: ${id}`);
      this.definitions.set(id, definition);
    }
  }

  get checks() {
    return [...this.definitions.values()].flatMap(({ checks }) => checks ?? []);
  }

  private order(): Definition[] {
    const ordered: Definition[] = [];
    const visiting = new Set<string>();
    const capabilities = new Map<string, Set<string>>();
    const visit = (id: string): Set<string> => {
      const seen = capabilities.get(id);
      if (seen) return seen;
      if (visiting.has(id)) throw new Error(`Dependency cycle at ${id}`);
      const definition = this.definitions.get(id);
      if (!definition) throw new Error(`Unknown module: ${id}`);
      visiting.add(id);
      const available = new Set(
        definition.manifest.dependencies.flatMap((dependency) => [
          ...visit(dependency),
        ]),
      );
      for (const capability of definition.manifest.requires) {
        if (!available.has(capability))
          throw new Error(`Missing capability ${capability} for ${id}`);
      }
      definition.manifest.provides.forEach((capability) =>
        available.add(capability),
      );
      capabilities.set(id, available);
      visiting.delete(id);
      ordered.push(definition);
      return available;
    };
    for (const id of this.definitions.keys()) visit(id);
    return ordered;
  }

  async start(): Promise<void> {
    try {
      for (const { manifest, load } of this.order()) {
        const module = await load();
        await module.start();
        this.loaded.set(manifest.id, module);
      }
    } catch (error) {
      try {
        await this.stop();
      } catch (rollback) {
        throw new AggregateError(
          [error, rollback],
          "Module startup and rollback failed",
        );
      }
      throw error;
    }
  }

  async stop(): Promise<void> {
    const errors: unknown[] = [];
    for (const [id, module] of [...this.loaded].reverse()) {
      this.loaded.delete(id);
      try {
        await module.stop();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, "Module shutdown failed");
  }

  get status(): { id: string; version: string; health: ModuleHealth }[] {
    return [...this.definitions.values()].map(
      ({ manifest: { id, version } }) => ({
        id,
        version,
        health: this.loaded.get(id)?.health() ?? "offline",
      }),
    );
  }
}
