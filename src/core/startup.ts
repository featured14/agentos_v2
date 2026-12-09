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
    this.running = Promise.all(
      this.providers.map(async ({ id, label, run }, index) => {
        try {
          this.results[index] = { id, label, ...(await run()) };
        } catch {
          this.results[index] = {
            id,
            label,
            state: "fail",
            detail: "Check could not finish. Retry the startup checks.",
          };
        }
      }),
    ).then(() => {
      this.running = undefined;
    });
    return this.running;
  }
}
