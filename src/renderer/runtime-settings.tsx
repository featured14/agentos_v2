import { useEffect, useState } from "react";
import { EllipsisVertical, KeyRound, Plus } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  connectedAccounts,
  initialSelection,
  runtimes,
  type RuntimeAction,
  type RuntimeId,
  type RuntimeState,
} from "../shared/runtimes";
import { Alert, AlertDescription } from "./components/ui/alert";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Input } from "./components/ui/input";
import { Skeleton } from "./components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
import { Badge } from "./ui/feedback";
import { Field } from "./ui/controls";
import { ModelFields } from "./model-fields";
import { fade, reveal, Reveal } from "./lib/motion";

const MotionCard = motion.create(Card);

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
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(9rem,11rem)_minmax(0,1fr)] items-start gap-6 overflow-auto px-[clamp(1rem,3vw,2.5rem)] py-6 [@media(max-width:900px)]:grid-cols-1 [@media(max-width:900px)]:gap-4">
      <nav
        aria-label="Settings sections"
        className="flex flex-col gap-[0.35rem] [@media(max-width:900px)]:w-full [@media(max-width:900px)]:flex-row [@media(max-width:900px)]:flex-wrap"
      >
        {sections.map((entry, i) => (
          <Button
            type="button"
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
      <div className="flex w-full min-w-0 max-w-[760px] flex-col gap-4 justify-self-center">
        <header className="flex min-w-0 flex-col gap-3">
          <h2>Accounts</h2>
          <p className="text-muted-foreground">
            Connect the accounts your local agents use.
          </p>
        </header>
        <Reveal show={!!error}>
          <p className="text-destructive" role="alert">
            {error}
          </p>
        </Reveal>
        {/* The detecting line folds away while the results fade in. */}
        <Reveal show={scan === "loading"}>
          <div
            className="flex min-w-0 items-center gap-3 text-[13px] text-muted-foreground"
            role="status"
          >
            <Skeleton aria-hidden="true" className="size-4 rounded-full" />
            Detecting available runtimes…
          </div>
        </Reveal>
        <Reveal show={scan !== "loading" && (scan === "error" || !state)}>
          <div className="flex min-w-0 items-center gap-3 text-[13px]">
            <p className="text-destructive" role="alert">
              {scan === "error"
                ? "Could not detect available runtimes."
                : "Runtime settings are unavailable."}
            </p>
            <Button
              type="button"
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
        </Reveal>
        {state &&
          (Object.keys(runtimes) as RuntimeId[]).map((runtime) => {
            const { label: title } = runtimes[runtime];
            const detected = state.detection[runtime];
            const entries = state.accounts.filter((a) => a.runtime === runtime);
            const connected = accounts.filter((a) => a.runtime === runtime);
            const preferred =
              connected.find((a) => a.isDefault) ?? connected[0];
            return (
              <MotionCard
                className="min-w-0 gap-3 p-4"
                role="region"
                key={runtime}
                aria-label={title}
                initial={fade.initial}
                animate={fade.animate}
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
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <h4 className="font-normal text-muted-foreground">
                    Accounts
                  </h4>
                  <Button
                    type="button"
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
                <Reveal show={adding === runtime}>
                  <form
                    className="flex min-w-0 flex-col gap-[0.6rem] rounded-lg border border-border p-[0.8rem]"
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
                    <div className="flex min-w-0 items-center gap-3">
                      <Button
                        type="button"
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
                </Reveal>
                <AnimatePresence initial={false}>
                  {login?.runtime === runtime && (
                    <motion.div key="login" {...reveal}>
                      <Alert
                        variant={
                          login.phase === "error" ? "destructive" : "default"
                        }
                        role={login.phase === "error" ? "alert" : undefined}
                      >
                        <KeyRound />
                        <AlertDescription>
                          <div>
                            <p
                              role={
                                login.phase === "error" ? undefined : "status"
                              }
                            >
                              {login.error ??
                                (login.phase === "verifying"
                                  ? "Verifying the account…"
                                  : login.phase === "canceling"
                                    ? "Canceling sign-in…"
                                    : "Finish sign-in in your browser. Select the account you want to connect.")}
                            </p>
                            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-3">
                              {login.needsCode && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => void action({ type: "code" })}
                                >
                                  Enter browser code
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="outline"
                                disabled={login.phase === "canceling"}
                                onClick={() => void action({ type: "cancel" })}
                              >
                                {login.phase === "error"
                                  ? "Dismiss"
                                  : "Cancel sign-in"}
                              </Button>
                            </div>
                          </div>
                        </AlertDescription>
                      </Alert>
                    </motion.div>
                  )}
                </AnimatePresence>
                <Reveal show={!entries.length}>
                  <p className="text-[13px] text-muted-foreground">
                    No accounts connected.
                  </p>
                </Reveal>
                {/* Rows open and fold as accounts are added and removed. */}
                <AnimatePresence initial={false}>
                  {entries.map((entry) => (
                    <motion.div key={entry.id} {...reveal}>
                      <div className="border-t border-border py-[0.4rem]">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="min-w-0 flex-1 truncate">
                            <span>{entry.label}</span>
                            {(entry.identity || entry.plan) && (
                              <span className="ml-2 text-[12px] text-muted-foreground">
                                {[entry.identity, entry.plan]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            )}
                          </div>
                          <AnimatePresence initial={false}>
                            {entry.isDefault && (
                              <motion.span
                                key="default"
                                className="inline-flex"
                                {...fade}
                              >
                                <Badge>Default</Badge>
                              </motion.span>
                            )}
                          </AnimatePresence>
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
                          <AnimatePresence initial={false}>
                            {entry.modelError && (
                              <motion.span
                                key="model-error"
                                className="inline-flex"
                                {...fade}
                              >
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span tabIndex={0} className="inline-flex">
                                      <Badge tone="warning">
                                        Models unavailable
                                      </Badge>
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {entry.models.length
                                      ? "Could not load the model catalog. Showing the last known models."
                                      : "Could not load the model catalog for this account."}
                                  </TooltipContent>
                                </Tooltip>
                              </motion.span>
                            )}
                          </AnimatePresence>
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild disabled={locked}>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Actions for ${entry.label}`}
                              >
                                <EllipsisVertical />
                              </Button>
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
                                      void action({
                                        type: "refresh",
                                        id: entry.id,
                                      })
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
                                    void action({
                                      type: "reconnect",
                                      id: entry.id,
                                    })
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
                        <AnimatePresence initial={false}>
                          {pendingRemove?.id === entry.id && (
                            <motion.div key="confirm" {...reveal}>
                              <div className="mt-2 flex min-w-0 flex-col gap-3">
                                <p className="text-[13px]">
                                  This removes the local credentials. Any agent
                                  assigned to this account will need it
                                  reconnected and will not switch accounts
                                  automatically.
                                </p>
                                <div className="flex min-w-0 items-center gap-3">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={locked}
                                    onClick={() => setPendingRemove(undefined)}
                                  >
                                    Keep account
                                  </Button>
                                  <Button
                                    type="button"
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
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </MotionCard>
            );
          })}
      </div>
    </div>
  );
}
