import { useEffect, useState } from "react";
import { ChevronDown, Download } from "lucide-react";
import { runtimes, type RuntimeId } from "../shared/runtimes";
import type {
  RuntimeInstall,
  RuntimeInstalls,
  RuntimeUpdateAction,
} from "../shared/runtime-updates";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./components/ui/collapsible";
import { Button } from "./ui/controls";
import { Progress } from "./ui/feedback";
import { Modal } from "./ui/modal";

export function useRuntimeInstalls(onChange: () => void) {
  const [installs, setInstalls] = useState<RuntimeInstalls>();
  useEffect(() => {
    let live = true;
    let pending = false;
    let again = false;
    async function load() {
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      do {
        again = false;
        const value = await window.shell
          .runtimeInstalls()
          .catch(() => undefined);
        if (!live) break;
        setInstalls(value);
      } while (again);
      pending = false;
    }
    const unsubscribe = window.shell.onRuntimeInstallsChanged(
      () => void load(),
    );
    void load();
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  const claude = installs?.claude.current?.version;
  const codex = installs?.codex.current?.version;
  useEffect(onChange, [claude, codex, onChange]);
  return installs;
}

function statusText(row: RuntimeInstall) {
  if (row.waiting)
    return `Switching to ${row.waiting.version} · ${row.activeTurns} active ${row.activeTurns === 1 ? "turn" : "turns"}`;
  if (row.update?.phase === "verifying") return "Verifying download";
  if (row.update?.phase === "downloading") {
    const progress = row.update.progress;
    return progress === undefined
      ? "Downloading"
      : `Downloading ${Math.floor(progress * 100)}%`;
  }
  if (row.update?.phase === "ready")
    return `${row.update.version} ready to install`;
  if (row.update?.phase === "retry") return "Version check timed out";
  if (row.update?.phase === "failed") return "Installation failed";
  if (row.phase === "repairing") return "Repairing runtime";
  if (row.phase === "installing") return "Checking the stable channel";
  if (row.phase === "error") return "Setup failed";
  if (row.checking) return "Checking the stable channel";
  return row.current ? "Up to date" : "Missing";
}

function RuntimeRow({
  row,
  action,
  confirm,
  setup,
}: {
  row: RuntimeInstall;
  action(type: RuntimeUpdateAction["type"], runtime?: RuntimeId): void;
  confirm: (row: RuntimeInstall) => void;
  setup?: boolean;
}) {
  const progress =
    row.update?.phase === "downloading" ? row.update.progress : undefined;
  const error = row.update?.error ?? row.error ?? row.checkError;
  const busy = row.checking || !!row.waiting;
  const showProgress =
    row.update?.phase === "downloading" ||
    row.update?.phase === "verifying" ||
    row.checking;
  const canRetry =
    row.phase === "error" ||
    row.update?.phase === "failed" ||
    row.update?.phase === "retry";
  const canUpdate =
    row.update?.phase === "ready" && !row.waiting && !row.checking;
  return (
    <li className="flex flex-col gap-3 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">
            {runtimes[row.runtime].label}
          </h3>
          <p className="text-sm text-muted-foreground">
            Installed {row.current?.version ?? "—"}
            {row.rolledBack && " · Rolled back"}
          </p>
          <p className="text-sm text-muted-foreground">
            Latest available {row.latestVersion ?? "—"}
          </p>
          <p className="text-sm text-muted-foreground">
            Last checked{" "}
            {row.lastCheckedAt
              ? new Date(row.lastCheckedAt).toLocaleString()
              : "—"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">
            <Badge variant={error ? "outline" : "secondary"}>
              {statusText(row)}
            </Badge>
          </span>
          {!setup && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => action("check-updates", row.runtime)}
            >
              Check now
            </Button>
          )}
          {canRetry && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => action("install", row.runtime)}
            >
              Retry
            </Button>
          )}
          {!setup && canUpdate && (
            <Button
              size="sm"
              onClick={() => action("apply-update", row.runtime)}
            >
              Update
            </Button>
          )}
        </div>
      </div>
      {showProgress && (
        <Progress
          className="h-1"
          value={progress === undefined ? null : progress * 100}
          aria-label={`${runtimes[row.runtime].label} update progress`}
        />
      )}
      {error && (
        <div className="text-sm text-destructive">
          <p>{error}</p>
          {row.current && (
            <p>Version {row.current.version} is still available.</p>
          )}
        </div>
      )}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button size="sm" variant="ghost">
            Details <ChevronDown />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 grid gap-2 rounded-md border bg-background p-3 text-sm">
          <dl className="grid gap-2 text-muted-foreground">
            <div>
              <dt className="font-medium text-foreground">Source</dt>
              <dd className="break-all">
                {row.current?.source ?? "Official vendor release catalog"}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">Location</dt>
              <dd className="break-all font-mono">
                {row.current?.path ?? "—"}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">Verification</dt>
              <dd>
                {row.current
                  ? `SHA-256 and vendor signature verified · ${new Date(row.current.verifiedAt).toLocaleString()}`
                  : "Pending installation"}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">Release channel</dt>
              <dd>Stable{row.current && ` · ${row.current.target}`}</dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">Storage</dt>
              <dd>{Math.ceil(row.diskBytes / (1024 * 1024))} MiB</dd>
            </div>
            {row.current?.quarantined && (
              <div>
                <dt className="font-medium text-foreground">
                  macOS quarantine
                </dt>
                <dd>
                  macOS may require an online verification on first launch.
                </dd>
              </div>
            )}
            {row.newerThanTested && (
              <div>
                <dt className="font-medium text-foreground">Compatibility</dt>
                <dd>Newer than the version tested with this app.</dd>
              </div>
            )}
          </dl>
          {!setup && row.previous && (
            <Button
              className="justify-self-start"
              variant="outline"
              size="sm"
              disabled={!!row.waiting || row.checking}
              onClick={() => confirm(row)}
            >
              Roll back to {row.previous.version}
            </Button>
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

export function RuntimeUpdates({
  installs,
  setup,
  continueSetup,
}: {
  installs: RuntimeInstalls;
  setup?: boolean;
  continueSetup?: () => void;
}) {
  const [rollback, setRollback] = useState<RuntimeInstall>();
  const [requestError, setRequestError] = useState(false);
  const rows = Object.values(installs);
  const ready = rows.filter((row) => row.current);
  const installing = rows.some(
    (row) => row.checking || row.phase === "installing",
  );
  const setupSummary =
    ready.length === rows.length
      ? "Both runtimes are ready."
      : installing
        ? "AgentOS is installing the runtimes for this Mac."
        : ready.length
          ? "You can retry the failed install later in System → Updates."
          : "Retry an install to continue.";
  function action(type: RuntimeUpdateAction["type"], runtime?: RuntimeId) {
    setRequestError(false);
    void window.shell
      .runtimeUpdate({ type, ...(runtime && { runtime }) })
      .catch(() => setRequestError(true));
  }
  return (
    <Card className="gap-4 px-5">
      <header className="grid gap-3">
        <div className="flex flex-wrap justify-between gap-3">
          <div className="grid gap-2">
            <h2 className="text-lg font-semibold">
              {setup ? "Set up runtimes" : "Runtimes"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {setup
                ? "AgentOS installs its own copies of Claude Code and Codex. Your terminal installs and sign-ins stay separate."
                : "AgentOS installs and verifies its own runtime copies. Terminal sign-ins are separate."}
            </p>
          </div>
          {!setup && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={rows.every(({ checking }) => checking)}
                onClick={() => action("check-updates")}
              >
                Check now
              </Button>
              <Button
                size="sm"
                disabled={
                  !rows.some(
                    (row) =>
                      row.update?.phase === "ready" &&
                      !row.waiting &&
                      !row.checking,
                  )
                }
                onClick={() => action("apply-update")}
              >
                <Download /> Update all
              </Button>
            </div>
          )}
        </div>
      </header>
      <div>
        {requestError && (
          <p role="alert" className="text-sm text-destructive">
            The runtime request could not be sent. Try again.
          </p>
        )}
        <ul className="divide-y">
          {rows.map((row) => (
            <RuntimeRow
              key={row.runtime}
              row={row}
              action={action}
              confirm={setRollback}
              setup={setup}
            />
          ))}
        </ul>
        {setup && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">{setupSummary}</p>
            <Button
              disabled={installing || !ready.length}
              onClick={continueSetup}
            >
              {!installing && ready.length === 1
                ? `Continue with ${runtimes[ready[0]!.runtime].label}`
                : "Continue"}
            </Button>
          </div>
        )}
      </div>
      {rollback && (
        <Modal
          title={`Roll back ${runtimes[rollback.runtime].label}?`}
          description={`Switch from ${rollback.current?.version} to ${rollback.previous?.version}. Active turns finish using their current version.`}
          close={() => setRollback(undefined)}
        >
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRollback(undefined)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                action("rollback", rollback.runtime);
                setRollback(undefined);
              }}
            >
              Roll back
            </Button>
          </div>
        </Modal>
      )}
    </Card>
  );
}
