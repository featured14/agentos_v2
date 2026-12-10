import { useEffect, useState } from "react";
import { EllipsisVertical, KeyRound, Plus } from "lucide-react";
import {
  connectedAccounts,
  initialSelection,
  runtimes,
  type RuntimeAction,
  type RuntimeId,
  type RuntimeState,
} from "../shared/runtimes";
import { Card } from "./components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Skeleton } from "./components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
import { Badge, Notice } from "./ui/feedback";
import { Button, Field, IconButton, Input } from "./ui/controls";
import { ModelFields } from "./model-fields";

const sections = ["Accounts", "General", "Appearance", "Storage", "About"];
const statusText = {
  connected: "Connected",
  "needs-sign-in": "Needs sign-in",
  error: "Check failed",
};

export function RuntimeSettings({
  state,
  load,
}: {
  state?: RuntimeState;
  load(): Promise<boolean>;
}) {
  const [scan, setScan] = useState<"loading" | "ready" | "error">("loading");
  const [scanAttempt, setScanAttempt] = useState(0);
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
  const locked =
    scan === "loading" || busy || (!!login && login.phase !== "error");

  useEffect(() => {
    let live = true;
    async function detect() {
      try {
        const result = await window.shell.runtimeAction({ type: "detect" });
        const ready = !result.error && (await load());
        if (live) setScan(ready ? "ready" : "error");
      } catch {
        if (live) setScan("error");
      }
    }
    void detect();
    return () => {
      live = false;
    };
  }, [load, scanAttempt]);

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
            className="justify-start"
          >
            {entry}
          </Button>
        ))}
      </nav>
      <div className="settings-content stack">
        <header className="stack">
          <h2>Accounts</h2>
          <p className="muted">Connect the accounts your local agents use.</p>
        </header>
        {error && (
          <p className="fail" role="alert">
            {error}
          </p>
        )}
        {scan === "loading" && (
          <div className="row small muted" role="status">
            <Skeleton aria-hidden="true" className="size-4 rounded-full" />
            Detecting available runtimes…
          </div>
        )}
        {scan !== "loading" && (scan === "error" || !state) && (
          <div className="row small">
            <p className="fail" role="alert">
              {scan === "error"
                ? "Could not detect available runtimes."
                : "Runtime settings are unavailable."}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => {
                setScan("loading");
                setScanAttempt((current) => current + 1);
              }}
            >
              Retry
            </Button>
          </div>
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
                <div className="flex items-center justify-between gap-3">
                  <h3>{title}</h3>
                  <Badge tone={detected?.version ? "pass" : "warning"}>
                    {detected?.version ? `v${detected.version}` : "Unavailable"}
                  </Badge>
                </div>
                <ModelFields
                  inline
                  prefix="Default "
                  models={preferred?.models ?? []}
                  choice={
                    preferred
                      ? initialSelection(preferred, state.defaults[runtime])
                      : { model: "", effort: null }
                  }
                  disabled={locked}
                  change={(selection) =>
                    void action({ type: "selection", runtime, selection })
                  }
                />
                <div className="row spread">
                  <h4 className="font-normal text-muted-foreground">
                    Accounts
                  </h4>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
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
                  <div key={entry.id} className="runtime-account">
                    <div className="row">
                      <div className="min-w-0 flex-1 truncate">
                        <span>{entry.label}</span>
                        {(entry.identity || entry.plan) && (
                          <span className="ml-2 caption muted">
                            {[entry.identity, entry.plan]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        )}
                      </div>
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
                      {entry.modelError && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span tabIndex={0} className="inline-flex">
                              <Badge tone="warning">Models unavailable</Badge>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            {entry.models.length
                              ? "Could not load the model catalog. Showing the last known models."
                              : "Could not load the model catalog for this account."}
                          </TooltipContent>
                        </Tooltip>
                      )}
                      <DropdownMenu modal={false}>
                        <DropdownMenuTrigger asChild disabled={locked}>
                          <IconButton
                            aria-label={`Actions for ${entry.label}`}
                            icon={<EllipsisVertical />}
                          />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() =>
                              void action({ type: "recheck", id: entry.id })
                            }
                          >
                            Re-check
                          </DropdownMenuItem>
                          {entry.status === "connected" ? (
                            <>
                              <DropdownMenuItem
                                disabled={!detected?.version}
                                onSelect={() =>
                                  void action({ type: "refresh", id: entry.id })
                                }
                              >
                                Refresh models
                              </DropdownMenuItem>
                              {!entry.isDefault && (
                                <DropdownMenuItem
                                  disabled={!detected?.version}
                                  onSelect={() =>
                                    void action({
                                      type: "default",
                                      id: entry.id,
                                    })
                                  }
                                >
                                  Set as default
                                </DropdownMenuItem>
                              )}
                            </>
                          ) : (
                            <DropdownMenuItem
                              disabled={!detected?.version}
                              onSelect={() =>
                                void action({ type: "reconnect", id: entry.id })
                              }
                            >
                              Reconnect
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          {entry.status === "connected" && (
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() =>
                                setPendingRemove({
                                  id: entry.id,
                                  action: "sign-out",
                                })
                              }
                            >
                              Sign out
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() =>
                              setPendingRemove({
                                id: entry.id,
                                action: "remove",
                              })
                            }
                          >
                            Remove
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {pendingRemove?.id === entry.id && (
                      <div className="stack mt-2">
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
                            variant="destructive"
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
                    )}
                  </div>
                ))}
              </Card>
            );
          })}
      </div>
    </div>
  );
}
