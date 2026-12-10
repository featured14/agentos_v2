import { useState } from "react";
import { Bot, KeyRound, Plus } from "lucide-react";
import {
  connectedAccounts,
  initialSelection,
  runtimes,
  type RuntimeAction,
  type RuntimeId,
  type RuntimeState,
} from "../shared/runtimes";
import { Card } from "./components/ui/card";
import { Badge, Notice } from "./ui/feedback";
import { Button, Field, Input } from "./ui/controls";
import { ModelFields } from "./model-fields";

const sections = [
  "Runtimes & Accounts",
  "General",
  "Appearance",
  "Storage",
  "About",
];
const statusText = {
  connected: "Connected",
  "needs-sign-in": "Needs sign-in",
  error: "Check failed",
};

export function RuntimeSettings({
  state,
  load,
  exit,
}: {
  state?: RuntimeState;
  load(): Promise<void>;
  exit(): void;
}) {
  const [adding, setAdding] = useState<RuntimeId>();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pendingRemove, setPendingRemove] = useState<{
    id: string;
    action: "sign-out" | "remove";
  }>();
  const accounts = connectedAccounts(state);
  const login = state?.login;
  const locked = busy || (!!login && login.phase !== "error");

  async function action(input: RuntimeAction) {
    setError("");
    setBusy(true);
    try {
      const result = await window.shell.runtimeAction(input);
      if (result.error) setError(result.error);
      else {
        if (input.type === "add") setAdding(undefined);
        if (input.type === "remove" || input.type === "sign-out")
          setPendingRemove(undefined);
      }
      await load();
    } catch {
      setError("Runtime settings are unavailable. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="work-body runtime-settings">
      <nav aria-label="Settings sections" className="settings-nav">
        {sections.map((entry, i) => (
          <Button
            variant={i ? "ghost" : "outline"}
            key={entry}
            disabled={i > 0}
            aria-current={i === 0 ? "page" : undefined}
            className="justify-between"
          >
            {entry}
            {i > 0 && <span className="caption muted">Later</span>}
          </Button>
        ))}
      </nav>
      <div className="settings-content stack">
        <header className="stack">
          <h2>Runtimes &amp; Accounts</h2>
          <p className="muted">Connect the accounts your local agents use.</p>
        </header>
        {error && (
          <p className="fail" role="alert">
            {error}
          </p>
        )}
        {!state && (
          <p className="muted" role="status">
            Runtime settings are not available yet.{" "}
            <Button variant="outline" onClick={() => void load()}>
              Try again
            </Button>
          </p>
        )}
        {state &&
          (Object.keys(runtimes) as RuntimeId[]).map((runtime) => {
            const { label: title } = runtimes[runtime];
            const detected = state.detection[runtime];
            const entries = state.accounts.filter((a) => a.runtime === runtime);
            const connected = accounts.filter((a) => a.runtime === runtime);
            const preferred =
              connected.find((a) => a.isDefault) ?? connected[0];
            return (
              <Card
                className="min-w-0 gap-3 p-4"
                role="region"
                key={runtime}
                aria-label={title}
              >
                <div className="row spread runtime-card-head">
                  <div className="stack">
                    <h3>{title}</h3>
                    <p className="muted caption runtime-path">
                      {detected?.path ?? "CLI not found on PATH"}
                    </p>
                  </div>
                  <Badge tone={detected?.version ? "pass" : "warning"}>
                    {detected?.version ? `v${detected.version}` : "Unavailable"}
                  </Badge>
                </div>
                {preferred && (
                  <div className="runtime-defaults stack">
                    <h4>Defaults for new agents</h4>
                    <ModelFields
                      prefix="Default "
                      models={preferred.models}
                      choice={initialSelection(
                        preferred,
                        state.defaults[runtime],
                      )}
                      disabled={locked}
                      change={(selection) =>
                        void action({ type: "selection", runtime, selection })
                      }
                    />
                    <p className="caption muted">
                      Applies to new selections only. Existing agents keep their
                      assigned account and model.
                    </p>
                  </div>
                )}
                <div className="row spread">
                  <h4>Accounts</h4>
                  <Button
                    variant="outline"
                    disabled={!detected?.version || locked || !!adding}
                    onClick={() => {
                      setLabel("");
                      setAdding(runtime);
                    }}
                  >
                    <Plus /> Add account
                  </Button>
                </div>
                {adding === runtime && (
                  <form
                    className="runtime-defaults stack"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (label.trim() && !locked)
                        void action({ type: "add", runtime, label });
                    }}
                  >
                    <Field
                      label="Account label"
                      help="Use a name such as Personal or Work."
                    >
                      {(id, help) => (
                        <Input
                          id={id}
                          aria-describedby={help}
                          maxLength={80}
                          value={label}
                          onChange={(event) =>
                            setLabel(event.currentTarget.value)
                          }
                          autoFocus
                          required
                        />
                      )}
                    </Field>
                    <div className="row">
                      <Button
                        variant="outline"
                        onClick={() => setAdding(undefined)}
                      >
                        Cancel
                      </Button>
                      <Button type="submit" disabled={!label.trim() || locked}>
                        Sign in
                      </Button>
                    </div>
                  </form>
                )}
                {login?.runtime === runtime && (
                  <Notice
                    icon={<KeyRound />}
                    tone={login.phase === "error" ? "fail" : ""}
                    alert={login.phase === "error"}
                  >
                    <p role={login.phase === "error" ? undefined : "status"}>
                      {login.error ??
                        (login.phase === "verifying"
                          ? "Verifying the account…"
                          : login.phase === "canceling"
                            ? "Canceling sign-in…"
                            : "Finish sign-in in your browser. Select the account you want to connect.")}
                    </p>
                    <div className="row runtime-actions">
                      {login.needsCode && (
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => void action({ type: "code" })}
                        >
                          Enter browser code
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        disabled={login.phase === "canceling"}
                        onClick={() => void action({ type: "cancel" })}
                      >
                        {login.phase === "error" ? "Dismiss" : "Cancel sign-in"}
                      </Button>
                    </div>
                  </Notice>
                )}
                {!entries.length && (
                  <p className="small muted">No accounts connected.</p>
                )}
                {entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="runtime-account stack"
                    aria-label={entry.label}
                  >
                    <div className="row spread runtime-card-head">
                      <div>
                        <strong>{entry.label}</strong>
                        {(entry.identity ||
                          entry.plan ||
                          entry.status === "connected") && (
                          <p className="caption muted">
                            {[entry.identity, entry.plan]
                              .filter(Boolean)
                              .join(" · ") || "Connected"}
                          </p>
                        )}
                      </div>
                      <div className="row">
                        {entry.isDefault && <Badge>Default</Badge>}
                        <Badge
                          tone={
                            entry.status === "connected" && detected?.version
                              ? state.checking.includes(entry.id)
                                ? "pass"
                                : "success"
                              : "warning"
                          }
                        >
                          {state.checking.includes(entry.id)
                            ? "Checking"
                            : !detected?.version
                              ? "CLI unavailable"
                              : statusText[entry.status]}
                        </Badge>
                      </div>
                    </div>
                    <p className="caption muted">
                      Last checked{" "}
                      <time dateTime={entry.checkedAt}>
                        {new Date(entry.checkedAt).toLocaleString()}
                      </time>
                    </p>
                    {entry.status === "connected" && (
                      <p className="caption muted">
                        {entry.modelError
                          ? entry.models.length
                            ? "Refresh failed · showing cached models"
                            : "Model catalog unavailable"
                          : `${entry.models.length} models from runtime`}
                      </p>
                    )}
                    {pendingRemove?.id === entry.id ? (
                      <div className="stack">
                        <p className="small">
                          This removes the local credentials. Any agent assigned
                          to this account will need it reconnected and will not
                          switch accounts automatically.
                        </p>
                        <div className="row">
                          <Button
                            variant="outline"
                            disabled={locked}
                            onClick={() => setPendingRemove(undefined)}
                          >
                            Keep account
                          </Button>
                          <Button
                            disabled={locked}
                            onClick={() =>
                              void action({
                                type: pendingRemove.action,
                                id: entry.id,
                              })
                            }
                          >
                            Confirm{" "}
                            {pendingRemove.action === "remove"
                              ? "removal"
                              : "sign-out"}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="row runtime-actions">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={locked}
                          onClick={() =>
                            void action({ type: "recheck", id: entry.id })
                          }
                        >
                          Re-check
                        </Button>
                        {entry.status === "connected" ? (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={locked || !detected?.version}
                              onClick={() =>
                                void action({ type: "refresh", id: entry.id })
                              }
                            >
                              Refresh models
                            </Button>
                            {!entry.isDefault && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={locked || !detected?.version}
                                onClick={() =>
                                  void action({ type: "default", id: entry.id })
                                }
                              >
                                Set as default
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={locked}
                              onClick={() =>
                                setPendingRemove({
                                  id: entry.id,
                                  action: "sign-out",
                                })
                              }
                            >
                              Sign out
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={locked || !detected?.version}
                            onClick={() =>
                              void action({ type: "reconnect", id: entry.id })
                            }
                          >
                            Reconnect
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() =>
                            setPendingRemove({ id: entry.id, action: "remove" })
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
                <p className="caption muted">
                  {runtime === "claude"
                    ? "Tokens are encrypted using a key stored in macOS Keychain."
                    : "Each account uses its own local Codex sign-in directory."}
                </p>
              </Card>
            );
          })}
        <div className="row runtime-actions">
          <Button
            variant="outline"
            disabled={!state || locked}
            onClick={() => void action({ type: "detect" })}
          >
            Detect CLIs again
          </Button>
          {accounts.length > 0 && (
            <Button onClick={exit}>
              <Bot /> Continue to Agents
            </Button>
          )}
        </div>
        <p className="caption muted">Gemini and Grok are coming later.</p>
      </div>
    </div>
  );
}
