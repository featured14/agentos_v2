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
    return row.activeTurns ? "Waiting for active turns" : "Switching version";
  if (row.update?.phase === "verifying") return "Verifying download";
  if (row.update?.phase === "downloading") {
    const progress = row.update.progress;
    return progress === undefined
      ? "Downloading"
      : `Downloading ${Math.floor(progress * 100)}%`;
  }
  if (row.update?.phase === "ready")
    return `${row.update.version} ready to install`;
  if (row.update?.phase === "failed") return "Installation failed";
  if (row.phase === "repairing") return "Repairing runtime";
  if (row.phase === "installing") return "Checking the stable channel";
  if (row.phase === "error") return "Setup failed";
  return row.current ? "Up to date" : "Missing";
}

function RuntimeRow({
  row,
  action,
  confirm,
}: {
  row: RuntimeInstall;
  action(type: RuntimeUpdateAction["type"], runtime?: RuntimeId): void;
  confirm?: (row: RuntimeInstall) => void;
}) {
  const progress =
    row.update?.phase === "downloading" ? row.update.progress : undefined;
  const error = row.update?.error ?? row.error ?? row.checkError;
  const canRetry = row.phase === "error" || row.update?.phase === "failed";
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
            {row.current ? `Installed ${row.current.version}` : "Not installed"}
            {row.rolledBack && " · Rolled back"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">
            <Badge variant={error ? "outline" : "secondary"}>
              {statusText(row)}
            </Badge>
          </span>
          {canRetry && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => action("install", row.runtime)}
            >
              Retry
            </Button>
          )}
          {confirm && canUpdate && (
            <Button
              size="sm"
              onClick={() => action("apply-update", row.runtime)}
            >
              Update
            </Button>
          )}
        </div>
      </div>
      {progress !== undefined && (
        <progress
          className="h-1 w-full accent-primary"
          value={progress}
          max={1}
          aria-label={`${runtimes[row.runtime].label} download progress`}
        />
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {row.current && confirm && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="ghost">
              Details <ChevronDown />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 grid gap-2 rounded-md border bg-background p-3 text-sm">
            <dl className="grid gap-2 text-muted-foreground">
              <div>
                <dt className="font-medium text-foreground">Location</dt>
                <dd className="break-all font-mono">{row.current.path}</dd>
              </div>
              <div>
                <dt className="font-medium text-foreground">Verification</dt>
                <dd>
                  SHA-256 and vendor signature verified ·{" "}
                  {new Date(row.current.verifiedAt).toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-foreground">Release channel</dt>
                <dd>Stable · {row.current.target}</dd>
              </div>
              <div>
                <dt className="font-medium text-foreground">Storage</dt>
                <dd>{Math.ceil(row.diskBytes / (1024 * 1024))} MiB</dd>
              </div>
              {row.current.quarantined && (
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
            {row.previous && (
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
      )}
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
  const checkedAt = rows
    .flatMap(({ lastCheckedAt }) => (lastCheckedAt ? [lastCheckedAt] : []))
    .sort()
    .at(-1);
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
              AgentOS installs and verifies its own runtime copies. Terminal
              sign-ins are separate.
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
        {!setup && checkedAt && (
          <p className="text-xs text-muted-foreground">
            Last checked {new Date(checkedAt).toLocaleString()}
          </p>
        )}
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
              confirm={setup ? undefined : setRollback}
            />
          ))}
        </ul>
        {setup && (
          <Button disabled={!ready.length} onClick={continueSetup}>
            {ready.length === 1
              ? `Continue with ${runtimes[ready[0]!.runtime].label}`
              : "Continue"}
          </Button>
        )}
      </div>
      {rollback && (
        <Modal
          title={`Roll back ${runtimes[rollback.runtime].label}?`}
          description={`Switch from ${rollback.current?.version} to ${rollback.previous?.version}. Active turns finish before the switch.`}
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
