import {
  quotaView,
  usageMaxAge,
  type Quota,
  type UsageAccount,
  type UsageSnapshot,
} from "../../shared/usage";
import { windowLabel } from "./data";

const sources = {
  claude: "From Claude turns run in AgentOS",
  codex: "Polled from Codex every 5 min",
  gemini: "Read from the Gemini CLI",
};

function readingAge(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)} d`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h`;
  if (minutes >= 1) return `${minutes} min`;
  return "less than a minute";
}

function RelativeTime({ at, now }: { at: number; now: number }) {
  const date = new Date(at);
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {now - at < 60_000 ? "Just now" : `${readingAge(at, now)} ago`}
    </time>
  );
}

export function UsageSource({
  account,
  history,
  lastReading,
  readings,
  now,
}: {
  account: UsageAccount;
  history?: UsageSnapshot;
  lastReading?: Quota;
  readings: Iterable<Quota>;
  now: number;
}) {
  const at = account.unlimited
    ? history?.unlimitedReadAt[account.id]
    : lastReading?.at;
  const attempt =
    history?.attempts[account.id] ??
    (account.source === "claude" && lastReading
      ? { at: lastReading.at }
      : undefined);

  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <h3 className="font-medium">Source</h3>
      <p>{sources[account.source]}</p>
      <p className="break-all">Account ID {account.id}</p>
      <p>
        {at === undefined ? (
          "No reading yet"
        ) : (
          <>
            Last reading <RelativeTime at={at} now={now} />
          </>
        )}
      </p>
      <p>
        {attempt ? (
          <>
            Last read attempt <RelativeTime at={attempt.at} now={now} />
          </>
        ) : (
          "No read attempt yet"
        )}
      </p>
      {attempt?.error && <p>{attempt.error}</p>}
      {account.unlimited && <p>No limits reported by Codex</p>}
      {Array.from(
        readings,
        (reading) =>
          quotaView(reading, account.unlimited, now).severity === "stale" && (
            <p key={reading.window}>
              {windowLabel[reading.window]} · Stale:{" "}
              {now - reading.at >= usageMaxAge
                ? `no reading for ${readingAge(reading.at, now)}`
                : "the reset time has passed"}
            </p>
          ),
      )}
    </div>
  );
}
