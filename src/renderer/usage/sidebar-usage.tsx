import { ChartNoAxesColumnIncreasing } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  quotaView,
  type Quota,
  type UsageAccount,
  type UsageWindow,
} from "../../shared/usage";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import { SidebarMenuButton } from "../components/ui/sidebar";
import { Button } from "../ui/controls";
import {
  cost,
  remainingTime,
  tokens,
  windows,
  windowLabel,
  type UsageState,
} from "./data";
import { tokenTotals } from "./accounts";
import { MeterValue, Severity, Track } from "./meters";
import { UsageSource } from "./source";

import { emptyReadings } from "./readings";
import { useQuotaClock } from "./clock";

type Props = {
  accounts: UsageAccount[];
  usage: UsageState;
  navigate(): void;
};

function BarDetails({
  account,
  window,
  reading,
  lastReading,
  usage,
  now,
}: {
  account: UsageAccount;
  window: UsageWindow;
  reading?: Quota;
  lastReading?: Quota;
  usage: UsageState;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const meter = quotaView(reading, account.unlimited, now);
  const totals = usage.history?.totals.find(
    (value) => value.account === account.id && value.window === window,
  );
  const expires = reading?.resets ?? 0;
  const name = `${account.name} ${windowLabel[window]}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-col gap-1 px-2 py-1 text-xs"
          aria-label={`${name}, ${account.unlimited ? "no reported usage limit" : reading ? meter.text + " left" : "awaiting reading"}. Details`}
          onPointerEnter={() => setOpen(true)}
          onPointerLeave={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
        >
          <MeterValue meter={meter} />
          <Track meter={meter} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="center"
        className="pointer-events-none w-60 space-y-2 p-3 text-xs"
        aria-label={`${name} details`}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <h3 className="font-semibold">{name}</h3>
        {meter.severity === "stale" && (
          <p className="text-muted-foreground">Last known reading.</p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 [&>dd]:text-right [&>dt]:text-muted-foreground">
          <dt>Left</dt>
          <dd>{meter.text}</dd>
          <dt>Used</dt>
          <dd>
            {reading && !account.unlimited
              ? `${100 - Math.round(meter.left)}%`
              : "—"}
          </dd>
          <dt>Updated</dt>
          <dd>
            {reading && !account.unlimited
              ? new Date(reading.at).toLocaleString()
              : "—"}
          </dd>
          <dt>{expires > now ? "Resets in" : "Resets"}</dt>
          <dd>
            {expires > now && !account.unlimited
              ? remainingTime(expires, now)
              : "—"}
          </dd>
          <dt>Tokens in</dt>
          <dd>{tokens(totals?.input)}</dd>
          <dt>Tokens out</dt>
          <dd>{tokens(totals?.output)}</dd>
          <dt>Est. cost</dt>
          <dd>{cost(totals?.cost)}</dd>
        </dl>
        <div className="border-t pt-2">
          <UsageSource
            account={account}
            history={usage.history}
            lastReading={lastReading}
            readings={reading ? [reading] : []}
            now={now}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

export const SidebarUsage = memo(function SidebarUsage({
  accounts,
  usage,
  navigate,
  expanded,
}: Props & { expanded: boolean }) {
  const [open, setOpen] = useState(false);
  const now = useQuotaClock(usage.readings);
  const pinned = useRef(false);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timeout.current), []);
  const rows = accounts.map((account) => ({
    account,
    ...(usage.readings.get(account.id) ?? emptyReadings),
  }));
  const meters = rows.flatMap(({ account, latest }) =>
    windows.map((window) =>
      quotaView(latest.get(window), account.unlimited, now),
    ),
  );
  const severity =
    meters.find((meter) => meter.severity === "danger") ??
    meters.find((meter) => meter.severity === "warning");
  const totals = useMemo(
    () => tokenTotals(accounts, usage.history),
    [accounts, usage.history],
  );
  const stay = () => clearTimeout(timeout.current);
  function leave() {
    stay();
    if (!pinned.current)
      timeout.current = setTimeout(() => setOpen(false), 180);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        stay();
        pinned.current = value;
        setOpen(value);
      }}
    >
      <PopoverTrigger asChild>
        <SidebarMenuButton
          type="button"
          aria-label="Show usage"
          aria-description={
            accounts.map(({ name }) => name).join(", ") || undefined
          }
          onPointerEnter={() => {
            stay();
            timeout.current = setTimeout(() => setOpen(true), 160);
          }}
          onPointerLeave={leave}
          onClick={(event) => {
            event.preventDefault();
            stay();
            const next = !pinned.current;
            pinned.current = next;
            setOpen(next);
          }}
        >
          {expanded ? (
            <>
              <span>Usage</span>
              <span
                aria-hidden
                className="ml-auto flex items-center gap-1 overflow-hidden"
              >
                {rows.map(({ account, latest }) => (
                  <span
                    key={account.id}
                    title={account.name}
                    className="flex shrink-0 items-center gap-0.5"
                  >
                    {windows
                      .filter(
                        (window) =>
                          account.unlimited ||
                          latest.has(window) ||
                          window === "sevenDay",
                      )
                      .map((window) => (
                        <Track
                          key={window}
                          meter={quotaView(
                            latest.get(window),
                            account.unlimited,
                            now,
                          )}
                          vertical
                        />
                      ))}
                    {account.unlimited && <span>∞</span>}
                  </span>
                ))}
              </span>
              {severity && <Severity meter={severity} />}
            </>
          ) : (
            <ChartNoAxesColumnIncreasing aria-hidden />
          )}
        </SidebarMenuButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="right"
        sideOffset={8}
        className="max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[var(--radix-popover-content-available-width)] space-y-3 overflow-y-auto p-3"
        aria-label="Usage allowances"
        onPointerEnter={stay}
        onPointerLeave={leave}
        onFocusCapture={stay}
        onOpenAutoFocus={(event) => {
          if (!pinned.current) event.preventDefault();
        }}
      >
        <h2 className="flex items-baseline gap-2 text-sm font-semibold">
          Usage{" "}
          <span className="text-xs font-normal text-muted-foreground">
            % left
            {usage.updated &&
              ` · updated ${new Date(usage.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
          </span>
        </h2>
        {usage.error && (
          <p role="status" className="text-xs text-destructive">
            Couldn’t read usage.
          </p>
        )}
        {usage.loading && !usage.history && (
          <p role="status" className="text-xs text-muted-foreground">
            Reading usage…
          </p>
        )}
        <div className="grid grid-cols-[minmax(0,1.9fr)_repeat(2,minmax(0,1fr))] items-center gap-x-2 gap-y-1 text-xs">
          <span className="text-muted-foreground">Account</span>
          <span className="text-center text-muted-foreground">5h</span>
          <span className="text-center text-muted-foreground">Week</span>
          {rows.map(({ account, latest, readings }) => (
            <div className="contents" key={account.id}>
              <span className="truncate font-medium" title={account.name}>
                {account.name}
              </span>
              {windows.map((window) => (
                <BarDetails
                  key={window}
                  account={account}
                  window={window}
                  reading={latest.get(window)}
                  lastReading={readings.at(-1)}
                  usage={usage}
                  now={now}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-end justify-between gap-2 border-t pt-3">
          <dl className="flex gap-3 text-xs">
            <div>
              <dt className="text-muted-foreground">Tokens today</dt>
              <dd>{tokens(totals?.today)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Last 7 days</dt>
              <dd>{tokens(totals?.week)}</dd>
            </div>
          </dl>
          <Button
            size="sm"
            onClick={() => {
              setOpen(false);
              pinned.current = false;
              navigate();
            }}
          >
            Open Usage
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
});
