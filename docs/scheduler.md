# Scheduler

Each main agent has a private schedule of reminders and wake-ups, sealed like
its task board: its tools and its Schedule tab only ever see its own. v1's
rules and agent tools are kept (v1 `docs/scheduler.md`); the design is in
`artifacts/scheduler-design/` (all recommendations accepted, except macOS
notifications and away/DND, which come later).

## Processes

```text
renderer (Schedule tab, chat cards) ─ shell:schedule IPC ─┐
agent host (schedule_* tools) ─ schedule.op host request ─┤
                                                           ▼
kernel: validates, checks the agent, forwards ── bus ── scheduler process
   │  delivers due runs (cards, wake-up turns)               (clock + rules)
   └─ storage worker (schedule_ tables) ◄── schedule.* storage requests ──┘
```

- **Scheduler process** (`src/scheduler/host.ts`, `engine.ts`): a Node-mode
  child started by the `scheduler` module through the process-backed module
  kind (`src/core/process-module.ts`). It leads its own process group,
  restarts after a crash within a budget of two (reset after 30 seconds
  running), and is reaped as a group when it stops. It owns the clock and the
  timing rules; it holds no state that isn't in SQLite.
- **Storage worker**: every row lives in `schedule_items`, `schedule_runs`
  and `schedule_chains` (`src/scheduler/migrations.ts`, prefix `schedule_`).
  The repository (`src/scheduler/repository.ts`) takes every agent-facing
  request with its agent ID in the SQL. The scheduler process reaches it
  through the kernel, which forwards only `schedule.*` requests (by schema).
- **Kernel**: the Schedule tab IPC (`src/main/schedule-ipc.ts`), the tool
  broker (`schedule.op` in `src/main/agent-services.ts`) and delivery
  (`src/main/schedule-delivery.ts`, wake-up turns in `src/main/chat-ipc.ts`).

While the scheduler process is down, nothing runs and the Schedule tab shows
"The schedule can't be loaded" with Try again (which starts it again once
its budget is spent). Chats, tasks and agents keep working; schedule tool
calls answer that the scheduler is restarting. Saved schedules are untouched
and catch up under their late and skip rules when it is back. The startup
"Core modules" check does not wait for it.

## Clock

No polling of due work. After every pass the engine asks storage for the next
time anything is due (a planned run, an expiry, a retry, a bounded repeat's
end or a chain deadline) and arms one timer for it. It runs a pass again when
something changes: a schedule is added or changed, an agent's turn ends (its
waiting wake-up may start), a project is archived or restored, the Mac wakes
or the screen unlocks (`powerMonitor`), or storage comes back. The timer is
never armed for more than 15 minutes: a guard against wall-clock jumps the OS
doesn't report, not a poll.

Times are stored as epoch milliseconds. Every cron runs in an explicit IANA
zone (`src/shared/schedule-time.ts`, no dependency): a wall time in a spring
gap runs shifted forward by the gap; in a fall overlap each wall time runs
once, at its first occurrence. The renderer uses the same code for the
dialog's preview.

## Rules kept from v1

- Reminders (`notify`): plain text, no model call, up to 20,000 bytes.
  Wake-ups (`wake`): a prompt for the agent's own later turn.
- `important` runs late after downtime; `droppable` needs `expiryMinutes` and
  is skipped when that late, counted from the planned time. A run is Late
  from 60 seconds.
- One run per planned time (run ID `<schedule>:<planned ms>`). Missed repeats
  collapse into their latest run; the next run keeps its phase. A repeating
  wake-up keeps only its latest waiting run.
- `inMinutes` is resolved once at creation. Bounded repeats (`everyMinutes`
  or cron with `until`) end within 24 hours; wake-ups are 5 minutes apart or
  more. Open-ended repeating wake-ups take one minute value and start at most
  hourly.
- Limits per agent: 10 active wake-ups (a chain counts once), 3 ordinary
  wake-up starts per rolling hour, 12 for chains and bounded repeats. Starts
  are counted when a run starts; a run that could not start (agent busy or
  offline) is released and not counted.
- Chains: only from the user's own chat turn, on a one-off wake-up; deadline
  within 24 hours (4 by default), at most 30 checks. Only the running check
  may add the next one, as a one-off wake-up at least 5 minutes away and
  before the deadline. A check that finishes without one ends the chain;
  a failed or stopped check ends it; the deadline or the check budget stops
  it with one notice.
- A run that was started when the app or the scheduler process stopped, and
  is not still running in the kernel, is recorded as failed (interrupted) and
  never run again.

## Agent tools

`schedule_add`, `schedule_list` and `schedule_cancel` (`src/scheduler/tools.ts`)
take v1's arguments and are core, hot tools for user and system turns on both
runtimes. They act on the agent's schedules in the project of the turn's chat.
The kernel builds the caller from its own record of the running turn: a turn
from the user's message in the app may create wake-ups and chains (it binds
them to its chat); a scheduled wake-up's turn may add reminders and only the
next check of its own chain. Agents don't get pause, resume, edit or run now
(the design keeps v1's three tools; the user has those in the tab).

## Delivery

- A reminder is a card in its chat (not a turn) and counts as unread until
  the chat is seen. The agent's next turn in that chat gets a one-line note
  of each reminder shown since its last reply.
- A wake-up runs as a system turn in its chat, with a note of what started it
  and the stored prompt. The chat shows a divider ("Scheduled wake-up ·
  title · time", numbered for chain checks) instead of a message, then the
  reply. "NO_REPLY" shows as "Nothing to report" and is not unread. Stop in
  the chat or the Schedule tab cancels it.
- "A new chat each run", or a chat that is gone, makes a new chat in the
  schedule's project (the latter says why). A schedule in an archived project
  is paused until the project is restored.
- Skipped runs, failed wake-ups and stopped chains show as notices with fixed
  reasons; the reply that set a schedule gets a chip with View.

## Notification events

Every delivery, skip, failure and stopped chain publishes a typed,
content-free event (`src/main/notification-events.ts`:
`schedule.reminder.delivered`, `schedule.wake.finished`,
`schedule.wake.failed`, `schedule.run.skipped`, `schedule.chain.stopped`)
with IDs only. Nothing subscribes yet; the coming Notifications feature does.

## Tests

- `tests/schedule-time.test.ts`: cron parsing, zones, daylight saving, fractional
  offsets, leap days, catch-up, v1's input rules.
- `tests/scheduler.test.ts`: the engine on a real temporary database: delivery,
  expiry, catch-up, sealing, limits, busy agents, hourly spacing, recovery,
  chains, pause, project archive, run now, edit, history paging, chat marks.
- `tests/scheduler-process.test.ts`: the real process and storage worker:
  timer delivery, crash and restart with schedules intact, the kernel deciding
  wake-up authority; notification events.
- `tests/process-module.test.ts`: the process-backed module kind.
- `e2e/schedule.spec.ts`: the tab, dialog, cards, chips, detail actions, a
  wake-up turn, sealing between agents, and a crash and restart of the
  scheduler process.

## Reminder notifications

A delivered reminder keeps its card and agent context note in the chat. The
notification inbox owns its unread state. The storage worker writes the inbox
item in the delivery transaction, using the owner, schedule and run IDs to
deduplicate it. Existing reminder cards stay in their chats after the migration.
After three failed attempts to locate a reminder destination, a system notice
links to the affected schedule. Ordinary wake-up failures stay in Schedule
history and the chat.
