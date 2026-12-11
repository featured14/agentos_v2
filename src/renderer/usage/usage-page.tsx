import { ChevronRight, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  localDay,
  quotaView,
  usageInterval,
  type Quota,
  type UsageAccount,
  type UsageHistory,
  type UsageWindow,
} from "../../shared/usage";
import { Card } from "../components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../components/ui/tabs";
import { Button } from "../ui/controls";
import { MeterValue, Track } from "./meters";
import {
  accountReadings,
  cost,
  tokens,
  windows,
  windowLabel,
  type UsageState,
} from "./data";

const dayMs = 24 * 60 * 60_000;

function AllowanceChart({
  readings,
  window,
  now,
}: {
  readings: Quota[];
  window: UsageWindow;
  now: number;
}) {
  const range = (window === "fiveHour" ? 1 : 7) * dayMs;
  const start = now - range;
  const points = readings
    .filter((value) => value.window === window && value.at >= start)
    .map((value) => ({
      bucket: Math.floor(value.at / usageInterval),
      x: 25 + ((value.at - start) / range) * 263,
      y: 12 + (value.rejected ? 1 : value.used) * 70,
    }));
  const title = `${windowLabel[window]} · % left over the last ${window === "fiveHour" ? "24 hours" : "7 days"}`;
  return (
    <figure className="space-y-2">
      <figcaption className="text-sm font-medium">{title}</figcaption>
      {!points.length ? (
        <p className="text-xs text-muted-foreground">Awaiting usage history.</p>
      ) : (
        <svg
          viewBox="0 0 300 104"
          role="img"
          aria-label={title}
          className="w-full"
        >
          {[100, 50, 0].map((value, index) => (
            <g key={value}>
              <text
                x="0"
                y={15 + index * 35}
                className="fill-muted-foreground text-[9px]"
              >
                {value}
              </text>
              <line
                x1="25"
                x2="288"
                y1={12 + index * 35}
                y2={12 + index * 35}
                className="stroke-border"
              />
            </g>
          ))}
          {points.map((point, index) => {
            const previous = points[index - 1];
            return previous && point.bucket - previous.bucket <= 1 ? (
              <line
                key={point.bucket}
                x1={previous.x}
                y1={previous.y}
                x2={point.x}
                y2={point.y}
                className="stroke-success stroke-2"
              />
            ) : (
              <circle
                key={point.bucket}
                cx={point.x}
                cy={point.y}
                r="2"
                className="fill-success"
              />
            );
          })}
          <text x="25" y="98" className="fill-muted-foreground text-[9px]">
            {window === "fiveHour" ? "24h ago" : "7 days ago"}
          </text>
          <text
            x="288"
            y="98"
            textAnchor="end"
            className="fill-muted-foreground text-[9px]"
          >
            Now
          </text>
        </svg>
      )}
    </figure>
  );
}

function TokenHistory({
  history,
  account,
}: {
  history: UsageHistory | undefined;
  account: UsageAccount;
}) {
  const days =
    history?.days.filter((value) => value.account === account.id) ?? [];
  const week = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - 6 + index);
    const label = date.toLocaleDateString(undefined, { weekday: "short" });
    return { day: localDay(date.getTime()), label };
  }).map(({ day, label }) => ({
    day,
    label,
    totals: days.find((value) => value.day === day),
  }));
  const peak = Math.max(1, ...days.map((value) => value.input + value.output));
  return (
    <>
      <figure className="space-y-2">
        <figcaption className="text-sm font-medium">
          Tokens per day · last 7 days
        </figcaption>
        <p className="text-xs text-muted-foreground">
          Input <span className="text-primary/70">■</span> · Output{" "}
          <span className="text-primary">■</span>
        </p>
        <div className="grid grid-cols-7 gap-x-2">
          {week.map(({ day, label, totals }) => (
            <div
              key={day}
              className="space-y-1 text-center text-xs text-muted-foreground"
            >
              <div
                className="flex h-24 flex-col-reverse items-center border-b"
                aria-hidden
              >
                <span
                  className="w-3/5 bg-primary/60"
                  style={{ height: `${((totals?.input ?? 0) / peak) * 100}%` }}
                />
                <span
                  className="w-3/5 bg-primary"
                  style={{ height: `${((totals?.output ?? 0) / peak) * 100}%` }}
                />
              </div>
              {label}
            </div>
          ))}
        </div>
      </figure>
      <div>
        <table className="w-full text-right text-xs tabular-nums [&_td]:py-1 [&_th]:py-1 [&_tr]:border-b">
          <caption className="pb-2 text-left text-sm font-medium">
            Tokens and estimated cost
          </caption>
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="text-left">
                Day
              </th>
              <th scope="col">In</th>
              <th scope="col">Out</th>
              <th scope="col">Est. cost</th>
            </tr>
          </thead>
          <tbody>
            {week.map(({ day, label, totals }) => (
              <tr key={day}>
                <th scope="row" className="text-left font-normal">
                  {label}
                </th>
                <td>{tokens(totals?.input)}</td>
                <td>{tokens(totals?.output)}</td>
                <td>{cost(totals?.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted-foreground">
          Estimates use provider-reported API costs where available.
        </p>
      </div>
    </>
  );
}

export function UsagePage({
  accounts,
  usage,
  actions,
  updates,
}: {
  accounts: (UsageAccount & { label: string })[];
  usage: UsageState;
  /** Extra header controls, such as a way back to a notification. */
  actions?: ReactNode;
  /** The latest update notice shown in the Updates section. */
  updates: string;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const now = Date.now();

  return (
    <Tabs value="usage" className="min-h-0 flex-1 gap-0">
      <header className="shrink-0 space-y-3 border-b px-8 pt-4 max-[900px]:px-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1>System</h1>
            <p className="text-sm text-muted-foreground">
              Runtimes, processes and health
            </p>
          </div>
          {actions}
        </div>
        <TabsList aria-label="System">
          <TabsTrigger value="usage">Usage</TabsTrigger>
        </TabsList>
      </header>
      <TabsContent value="usage" className="min-h-0 overflow-auto">
        <div className="mx-auto max-w-6xl space-y-3 px-8 py-4 max-[900px]:px-4">
          <section
            aria-label="Updates"
            className="flex flex-col gap-2 rounded-lg border bg-card p-5"
          >
            <h2 className="text-lg font-semibold">Updates</h2>
            <p className="text-sm text-muted-foreground">{updates}</p>
          </section>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-96 text-xs text-muted-foreground">
              Allowance history, recorded tokens and estimated cost by account.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {usage.updated && (
                <span className="text-xs text-muted-foreground">
                  Updated{" "}
                  {new Date(usage.updated).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setOpen(
                    open.size
                      ? new Set()
                      : new Set(accounts.map(({ id }) => id)),
                  )
                }
              >
                {open.size ? "Collapse all" : "Expand all"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={usage.loading}
                onClick={() => void usage.refresh()}
              >
                <RefreshCw aria-hidden />
                {usage.error ? "Try again" : "Refresh"}
              </Button>
            </div>
          </div>
          {usage.error && (
            <p role="status" className="text-sm text-destructive">
              Couldn’t read usage.
            </p>
          )}
          {accounts.map((account) => {
            const { readings, latest } = accountReadings(
              usage.history,
              account,
            );
            const last = readings.at(-1);
            return (
              <Collapsible
                key={account.id}
                open={open.has(account.id)}
                onOpenChange={(value) =>
                  setOpen((current) => {
                    const next = new Set(current);
                    if (value) next.add(account.id);
                    else next.delete(account.id);
                    return next;
                  })
                }
              >
                <Card className="gap-0 rounded-lg py-0 shadow-none">
                  <h2>
                    <CollapsibleTrigger asChild>
                      <Button
                        variant="ghost"
                        className="group grid h-auto w-full grid-cols-[0.8rem_minmax(4.5rem,1fr)_minmax(3.75rem,1fr)_minmax(3.75rem,1fr)_8rem] items-center gap-3 px-4 py-3 text-left max-[740px]:grid-cols-[0.65rem_minmax(3rem,1fr)_minmax(3rem,1fr)_minmax(3rem,1fr)] max-[740px]:gap-1.5 max-[740px]:px-2"
                        aria-label={account.name}
                      >
                        <ChevronRight
                          className="size-3 transition-transform group-data-[state=open]:rotate-90"
                          aria-hidden
                        />
                        <span className="min-w-0">
                          <span className="block truncate">{account.name}</span>
                          <span className="block truncate text-xs font-normal text-muted-foreground">
                            {account.label}
                          </span>
                        </span>
                        {windows.map((window) => {
                          const meter = quotaView(
                            latest.get(window),
                            account.unlimited,
                            now,
                          );
                          return (
                            <span
                              key={window}
                              className="grid min-w-0 grid-cols-[auto_1fr_auto] items-center gap-1 text-xs max-[740px]:grid-cols-[auto_1fr]"
                            >
                              <span className="text-muted-foreground">
                                {windowLabel[window]}
                              </span>
                              <span className="max-[740px]:col-span-2 max-[740px]:row-start-2">
                                <Track meter={meter} />
                              </span>
                              <MeterValue meter={meter} />
                            </span>
                          );
                        })}
                        <span className="truncate text-right text-xs font-normal text-muted-foreground max-[740px]:hidden">
                          {account.unlimited
                            ? "No reported limit"
                            : last
                              ? `Updated ${new Date(last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                              : "Awaiting reading"}
                        </span>
                      </Button>
                    </CollapsibleTrigger>
                  </h2>
                  <CollapsibleContent
                    role="region"
                    aria-label={`${account.name} history`}
                    className="border-t p-4"
                  >
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-5">
                      {!account.unlimited &&
                        windows
                          .filter(
                            (window) =>
                              latest.has(window) || window === "sevenDay",
                          )
                          .map((window) => (
                            <AllowanceChart
                              key={window}
                              readings={readings}
                              window={window}
                              now={now}
                            />
                          ))}
                      <TokenHistory history={usage.history} account={account} />
                    </div>
                  </CollapsibleContent>
                </Card>
              </Collapsible>
            );
          })}
        </div>
      </TabsContent>
    </Tabs>
  );
}
