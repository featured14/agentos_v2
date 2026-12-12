import type { CheckResult, StartupStatus } from "../shared/shell";

export interface CheckProvider {
  id: string;
  label: string;
  run(): CheckResult | Promise<CheckResult>;
}

export class StartupChecks {
  private results: StartupStatus["checks"] = [];
  private running?: Promise<void>;

  constructor(private readonly providers: readonly CheckProvider[]) {}

  get status() {
    return this.results;
  }

  get ready() {
    return (
      this.results.length > 0 &&
      this.results.every(({ state }) => state === "pass" || state === "warning")
    );
  }

  run() {
    if (this.running) return this.running;
    this.results = this.providers.map(({ id, label }) => ({
      id,
      label,
      state: "pending",
      detail: "Checking…",
    }));
    this.running = this.runProviders().then(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Refresh selected rows while their last results remain available. */
  async refresh(ids: readonly string[]) {
    while (this.running) await this.running;
    await this.runProviders(ids);
  }

  private async runProviders(ids?: readonly string[]) {
    // A full retry replaces this array, so results from an older refresh
    // cannot overwrite that retry's results.
    const results = this.results;
    await Promise.all(
      this.providers.map(async ({ id, label, run }, index) => {
        if (ids && !ids.includes(id)) return;
        try {
          results[index] = { id, label, ...(await run()) };
        } catch {
          results[index] = {
            id,
            label,
            state: "fail",
            detail: "Check could not finish. Retry the startup checks.",
          };
        }
      }),
    );
  }
}
