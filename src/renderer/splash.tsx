import { Bot, Check, Clock, TriangleAlert, X } from "lucide-react";
import type { CheckResult, StartupStatus } from "../shared/shell";
import { Badge } from "./ui/feedback";
import { Button } from "./ui/controls";

const labels = {
  pass: [Check, "Pass"],
  warning: [TriangleAlert, "Warning"],
  fail: [X, "Fail"],
  pending: [Clock, "Pending"],
} as const;

export function Splash({
  status,
  error,
  retry,
  proceed,
}: {
  status?: StartupStatus;
  error: boolean;
  retry(): void;
  proceed(): void;
}) {
  const checks = status?.checks ?? [];
  const count = (state: CheckResult["state"]) =>
    checks.filter((check) => check.state === state).length;
  const done = checks.length - count("pending");
  const failed = count("fail");
  const complete = checks.length > 0 && done === checks.length;
  const attention = error || (complete && failed > 0);
  return (
    <main className="splash">
      <section className="splash-inner" aria-labelledby="startup-heading">
        <header className="splash-head">
          <span className="mark">
            <Bot aria-hidden="true" />
          </span>
          <p className="overline">AgentOS / Startup</p>
          <h1 id="startup-heading">
            {attention
              ? "Startup needs attention"
              : complete
                ? "Ready to open"
                : "Checking this Mac"}
          </h1>
          <p className="muted">
            {attention
              ? "You can open the workspace, but agent activation is unavailable."
              : "AgentOS opens automatically when checks pass or report warnings only."}
          </p>
        </header>
        <ul className="checklist" aria-label="Startup checks">
          <li className="check-top row spread">
            <strong>System checks</strong>
            <span className="mono muted">
              {checks.length
                ? `${done} / ${checks.length} checked`
                : "Preparing…"}
            </span>
          </li>
          {checks.map(({ id, label, state, detail }) => {
            const [Icon, text] = labels[state];
            return (
              <li className="check-row" key={id}>
                <span className={`state-icon ${state}`}>
                  <Icon aria-hidden="true" />
                </span>
                <div className="detail">
                  <strong>{label}</strong>
                  <p className={`small ${state === "fail" ? "fail" : "muted"}`}>
                    {detail}
                  </p>
                </div>
                <Badge tone={state}>{text}</Badge>
              </li>
            );
          })}
        </ul>
        <p className="outcome small muted" role="status">
          {error
            ? "Checks are unavailable. Retry or restart AgentOS."
            : complete
              ? `${count("pass")} passed · ${count("warning")} warnings · ${failed} failed`
              : `${done} checks completed`}
        </p>
        {attention && (
          <div className="start-actions row">
            <Button variant="ghost" onClick={proceed}>
              Continue anyway
            </Button>
            <Button onClick={retry}>Retry</Button>
          </div>
        )}
      </section>
    </main>
  );
}
