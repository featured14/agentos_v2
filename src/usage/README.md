# Usage polling and history

`host.ts` runs as a supervised `ProcessModule` child, at nice 10 or at its
inherited niceness when that is higher. It owns the
minute maintenance clock and Codex app-server sessions, JSON parsing and the
10-second network timeout. The kernel brokers connected account launch targets,
managed-runtime leases, numeric observations and cached snapshots. It does not
spawn the quota CLI. `RuntimeProvider.readCodexUsage` remains an injected numeric
fixture hook; the production provider has no quota reader.

The host receives only the requested account ID, verified executable, five
allowlisted environment fields and confinement paths. It uses the existing
Seatbelt launcher with no workspace grants and `fullAccess: false`, a private
`usage-poller` workspace with read-only access, and a disposable writable
credential copy for each poll. After the CLI closes, the host atomically
persists a valid changed credential for the same account if its
`last_refresh` is newer than both the seed and the stored credential.
The host deletes the copy before replying, sweeps
leftovers at startup, and clears the affected account's poll state on sign-out
or removal. CLI children inherit the poller's group, so supervision reaps
them too.

A Codex turn reserves its account before cancelling a poll. The host closes
that account's CLI, sweeps orphaned group members while preserving other live
CLI trees, and completes credential write-back and cleanup before acknowledging
the cancellation. If it misses the 400 ms
deadline, the kernel reaps and restarts the group. If group cleanup fails,
only accounts with unconfirmed cleanup wait for recovery. The kernel retries
cleanup in the background and Usage displays its saved readings and polling
status. A target whose credential preparation finishes after cancellation
cannot start a CLI. Account verification and sign-out also wait for active
polls before touching the account file. Saving a completed observation does
not hold a turn's credential reservation.

The child owns periodic polling, including when no renderer timer is running.
Window show/hide/minimize/restore events are visibility hints. Per-account
minimum intervals are five minutes, or one minute after a completed turn;
active turns and account checks suppress new polls. `shell.usage()` returns the
stored snapshot immediately and can request a background refresh. Completion
pushes the existing `shell:usage-changed` event. Renderer should remove the
redundant interval in `usage/data.ts`; no new IPC or preload API is required.
Existing callers remain compatible until that adapter lands.

The Usage schema's second migration backfills independent latest-window rows
and incremental UTC-hour token aggregates, adds the account/time index, and
maintains both with SQL triggers in the turn transaction. Requests use bounded
24-hour/five-hour-window and seven-day/weekly-window series (at most 300 points
per account/window, including the latest even when stale). Each chart slot
keeps its newest sample; resets, rejection and account attribution are preserved.
Requests accept up to 64 account IDs; legacy requests select at most 64 accounts.

Token totals combine complete hours with exact partial-hour turn ranges, so
provider reset boundaries and local calendar days remain exact, including DST
and fractional-hour timezones. Duplicate turn IDs do not double count, and any
unknown cost makes that period's cost unknown. The last seven local days are
returned. Latest windows are separate from retained chart samples. The child
requests retention maintenance once a minute: at most 2,000 quota rows older
than 14 days are removed per request. History reads never perform retention.
