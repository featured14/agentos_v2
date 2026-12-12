# AgentOS v2 core

```text
React shell → sandboxed preload → Electron kernel (main process)
                                     ├─ window, preload IPC routing, startup checks
                                     ├─ credentials (safeStorage), runtime accounts
                                     ├─ storage worker thread → SQLite (only writer)
                                     ├─ memory writer thread → recall, memory tools, every memory write
                                     │     └─ embedder child (nice 10)
                                     ├─ memory reader thread → Memory page views (read-only)
                                     ├─ tasks module: archive timer (SQL runs in the storage worker)
                                     ├─ scheduler module → scheduler process (own group, restart budget)
                                     └─ process supervisor
                                          ├─ IPC → agent host A (POSIX group A)
                                          │         ├─ chat turns, recall, agentos MCP bridge
                                          │         ├─ runtime CLI and chat-title CLI (Seatbelt, host's group)
                                          │         └─ subagent run children
                                          └─ IPC → agent host B (POSIX group B) …
```

The kernel owns the window, the preload IPC handlers, composition, lifecycle,
the single storage writer, credentials and the memory engine. It does not run
chat turns. The supervisor starts one agent host per enabled main agent: when
startup checks pass, when an agent is activated, and on demand at its first
message. Deleting an agent stops its host. Agent hosts execute in separate
Node-mode children (`ELECTRON_RUN_AS_NODE`), not Electron utility processes,
because Node spawn supports detached POSIX process groups, which the process
controls below depend on. Subagents inherit the agent's group.
There is no shared application state between agent hosts. This is crash isolation for trusted code, not an OS security sandbox. Processes that
change groups or sessions can escape group cleanup. Do not onboard
untrusted executables on this basis.

## Where each module runs

The rule: the kernel (Electron main) validates, authorizes and forwards. It
does not parse CLI output, scan history, run model calls or shape large result
sets. Every branch that adds a feature says here which process it runs in.

| Component                                                                                     | Runs in                                                                                                                                                                                                                                                                              | Notes                                                                                     |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Window, preload IPC routing, startup checks                                                   | Kernel                                                                                                                                                                                                                                                                               | IPC handlers validate (zod), check the sender and forward                                 |
| Credentials (safeStorage), runtime accounts, CLI `--version` probes, sign-in and model checks | Kernel; the CLIs are async children                                                                                                                                                                                                                                                  | By design: credentials never leave the kernel except as a launch target                   |
| Seatbelt probe                                                                                | Kernel, async `execFile`                                                                                                                                                                                                                                                             | Never blocks the event loop                                                               |
| Chat turn: CLI spawn, stdout parsing, events, save                                            | Agent host (`agent/serve.ts`, `agent/chat-turn.ts`)                                                                                                                                                                                                                                  | Deltas coalesced to 30 ms or 4 KiB before they reach the kernel                           |
| `agentos` tool bridge; families `clock`, `memory`, `tasks`                                    | Agent host                                                                                                                                                                                                                                                                           | Data goes through typed host requests; the kernel broker checks scope and forwards        |
| Chat titles                                                                                   | Kernel picks the account and hands over its launch target; the agent host runs the title CLI and parses it (`agent/title.ts`)                                                                                                                                                        | See [Chat titles](#chat-titles)                                                           |
| Chat compaction                                                                               | Kernel decides when (manual Compact or a reply past 85% of the context window) and sends `compact.start`; the agent host resumes the session for a continuation note (`agent/chat-turn.ts`); the storage worker saves the note and marker in one transaction (`runtimes/storage.ts`) | See [Compacting a chat](#compacting-a-chat)                                               |
| Tasks, projects, chats storage, unread counts                                                 | Storage worker (`tasks/repository.ts`, `runtimes/storage.ts`)                                                                                                                                                                                                                        | Renderer → `shell:work` IPC → storage worker                                              |
| Archiving Done and Won't Do tasks after 24 hours                                              | `tasks` module (`tasks/module.ts`): a one-minute timer in the kernel, started and stopped by the module registry; the UPDATE runs in the storage worker                                                                                                                              | When tasks moved, the kernel asks for a recall index sync of every agent's board          |
| Shared-memory approvals                                                                       | Renderer → memory IPC → memory writer lane                                                                                                                                                                                                                                           |                                                                                           |
| Memory recall and memory tools                                                                | Memory writer thread, reached from the host through the kernel                                                                                                                                                                                                                       |                                                                                           |
| Tasks in recall: index sync                                                                   | Kernel relays only (`main/task-recall.ts`): after a board write, and for every agent when the `tasks` module archived tasks or first sees storage healthy after a start, it pages `task.feed` from the storage worker to the memory writer; one sync per agent at a time             | See [Tasks in recall](memory-m1.md#tasks-in-recall)                                       |
| Tasks in recall: indexing, redaction, recall                                                  | Memory writer thread (`memory/task-index.ts`), in the agent's private store; recall embeds missing entries                                                                                                                                                                           | The chat's project and its archived state come from the kernel's own check                |
| Memory page views                                                                             | Memory reader thread                                                                                                                                                                                                                                                                 | Turn times still pass through the kernel (open: audit slip 3)                             |
| Embedder                                                                                      | Forked child, nice 10, exits when idle                                                                                                                                                                                                                                               |                                                                                           |
| Fonts, board drag and layout                                                                  | Renderer                                                                                                                                                                                                                                                                             | Fonts are local assets under CSP `font-src 'self'`                                        |
| Scheduler: clock, due times, catch-up, limits, chains                                         | Scheduler process (`scheduler/host.ts`, `scheduler/engine.ts`), started by the `scheduler` module as a process-backed module; SQL in the storage worker through the kernel                                                                                                           | See [scheduler.md](scheduler.md). Down: schedules wait, the rest keeps working            |
| Usage polling                                                                                 | Usage process (`usage/host.ts`), its own supervised process group, nice 10 or lower priority                                                                                                                                                                                         | Down: shows saved usage. Only accounts with unfinished cleanup may wait.                  |
| Scheduler delivery: reminder cards, wake-up turns, notification events                        | Kernel forwards (`main/schedule-delivery.ts`, `main/chat-ipc.ts`); wake-up turns run in the agent host like any turn                                                                                                                                                                 | Events are content-free; the inbox consumes reminder deliveries                           |
| Managed runtimes: download, verify, extract, probe, update checks                             | Managed-runtimes process (`runtimes/managed/`), supervised process group                                                                                                                                                                                                             | See the managed-runtimes section below                                                    |
| Usage: history SQL and page shaping                                                           | Storage worker (`usage/storage.ts`); renderer charts                                                                                                                                                                                                                                 | Bounded reads and history trim (Usage workstream)                                         |
| Notifications: inbox, read state, retention, paging                                           | Storage worker (`notifications/storage.ts`); kernel authorizes and relays                                                                                                                                                                                                            | 50 rows, 280-character previews; full item by ID on open; independent unread count        |
| Notification events and recovery                                                              | Storage triggers plus worker revision checks; kernel coalesces invalidations                                                                                                                                                                                                         | Content-free pushes; catch-up refreshes the first page and any older range already loaded |
| Sounds                                                                                        | Renderer (`sound-catalogue.ts`), synthesized Web Audio                                                                                                                                                                                                                               | Saved choices in storage; 10-second notification burst window                             |
| System page and navigation                                                                    | Renderer; authorized IPC to the owning modules                                                                                                                                                                                                                                       | No heavy processing in the page itself                                                    |
| Window state                                                                                  | Kernel, small debounced write                                                                                                                                                                                                                                                        |                                                                                           |

Memory is still created by `startApp` rather than registered as a module,
and there is no bus handshake yet (audit items G and J). Each memory lane
has a 64-request queue cap, request deadlines (60 seconds writer, 30 seconds
reader), two replacements on demand, and a budget reset after a successful
reply following 30 seconds of service. A timeout rejects every queued call
and terminates the worker before a replacement can open the same store.
If either lane exhausts its restart budget, the shell shows a degraded memory
banner. Retry resets the exhausted lane's budget and probes its replacement.
The banner clears when all exhausted lanes respond.
Reads still fall back to the writer for stores it has not created yet; removal
waits for the reader to release its handles, including after a timeout.
Recall's separate 400 ms user-facing deadline is unchanged. Shutdown allows
one second for a queued close before terminating. Writer and reader V8 old
heaps are capped at 512 MiB and 256 MiB respectively.

The process-backed module kind (audit item K) is `core/process-module.ts`: a
Node-mode child that leads its own POSIX group, a private typed bus with a
10-second hello deadline, restart within a budget (two by default, reset after
30 seconds of responsive running), group reaping before replacement, and
`degraded` health while it is not running. The bus handles schema-validated
ping/pong frames separately from application requests. Both `ProcessModule`
and `AgentProcess` use `core/liveness.ts`: a probe every 10 seconds, with a
10-second response deadline and failure after three consecutive misses
(detection within about 40 seconds of an idle hang). Disconnect and exit fail
immediately; stopping cancels probes and retries and rejects pending RPC.
If group reaping fails, `ProcessModule` retains the PID even after releasing
its child handle. Repeated `stop()` calls reject while that PID remains
unreaped, and start/restart stay blocked; an offline state alone does not
confirm cleanup. A successful stop remains idempotent.

Agent hosts retain their separate lifecycle wrapper: `AgentProcess` has
owner-scoped host services, turn/status events, `whenRunning` waiters and
configurable agent budgets, whereas `ProcessModule` has a generic hello and
health contract. The bus, liveness monitor and group reaper are shared. A full
wrapper migration is deferred to avoid changing in-flight turn recovery;
the remaining gap is duplicated spawn/retry/stop orchestration, not missing
heartbeat coverage. Scheduler and agent-host recovery contracts are preserved.

## Chat titles

A new chat gets its first message's shortened first line at once. The kernel
(`main/chat-titles.ts`) then asks for a 2 to 3 word title in the background,
using the same prompt for every runtime. Messages with private text keep the
local title. Only the safe part of a message is sent, with credential text
redacted or cut. The kernel uses the runtime and account in the agent's
active definition and leases that runtime's managed binary. Title runs prefer
the models and efforts in `core/runtime-adapter-manifest.ts` when the account
offers them, with the agent's configured model and effort as the model
fallback. If the bound account or runtime is unavailable, the chat keeps the
local title.

The kernel hands the launch target to the chat agent's host in a one-shot
`title` request while the Seatbelt check passes. The host runs the CLI
without a saved session through its Seatbelt launcher, with read-only
access to the agent's default workspace and no AgentOS tools. The CLI is a
direct child in the host's process group. The host parses the CLI's output
and returns the cleaned title, which the kernel checks again before renaming
the chat. A host runs one title at a time and a failure keeps the first-line
title. The group sweep after a turn spares the process trees of the
host's live children, so a title running beside a turn keeps its helpers.
When a title ends with no turn running, the host sweeps its group at once; when it
ends during a turn, that turn's cleanup sweeps again before the turn settles.
Sweeps run one at a time, each with a fresh scan, and a turn or title waits
for them before it starts.

## Chat in the agent host

The renderer still sends `shell:chat-send` to the kernel. The kernel checks
readiness and that the agent is an enabled main agent, starts its host if
needed, and forwards the turn (`turn.start`, with whether the Seatbelt check
passed). The host (`src/agent/serve.ts`, `src/agent/chat-turn.ts`) resolves
the agent's definition, session and workspace, injects recall, serves the
`agentos` MCP listener (see [tools.md](tools.md)), spawns the runtime CLI through the Seatbelt launcher,
parses its output and saves the turn. Stream deltas are coalesced in the host
(30 ms or 4 KiB) before they cross to the kernel, which relays every event to
the window unchanged. `shell:chat-interrupt` becomes `turn.cancel`.

### Compacting a chat

A chat whose native context fills is compacted in place: it keeps its ID,
project and every saved turn, and history search and recall still read those
turns. After each reply the runtime adapter reports the native context
(`context` turn event): Claude from its newest main-thread API call against
the window in its result (200k when none), Codex from the newest
`token_count` entry of its own session log under `CODEX_HOME` (its
`--json` usage is summed over calls). The kernel stores it with the session
and shows it in the chat bar. When a reply passes 85% of the window, or the
user picks Compact conversation in the chat menu, the kernel sends
`compact.start` to the agent host. The host resumes the chat's session with a
request for a continuation note (no recall, persona or AgentOS tools;
Claude runs it without tools, every granted folder and the agent's home are
read-only for it whatever the agent's grants, and any tool use stops it) and
returns the note in its reply. The kernel then writes `runtime.chat.compact`,
which drops that session (only while it is still the chat's) and stores the
note with a compaction marker after the chat's newest turn, in one
transaction; a host that dies first leaves the chat as it was. The next
turn starts a fresh native session whose first prompt carries the note; saving
that turn clears it. A note from a memory-off session only opens another
memory-off session. Every runtime compacts this same way, since their own
compaction commands are not all available to one-shot turns. The chat shows a
"Conversation compacted" divider at each marker and refuses messages while a
compaction runs.

The host reaches kernel-owned state only through typed host requests
(`src/agent/protocol.ts`), served by `src/main/agent-services.ts`: its own
agent's registry entry, chat session, chat writes and bounded history reads
(the newest remembered turn, one turn by ID, and a search that runs in the
storage worker and returns only hits; never the whole transcript); the launch
target of the account bound to its active definition (including the account
credential, which the turn needs in the CLI's environment); and memory
`recall`, `tool` and `log` calls under its own agent's non-operator identity.
The kernel adds the agent ID to every storage call and rejects identities for
any other agent, so no database is opened by a second writer.

The runtime CLI runs inside the agent host's process group, so the host's
group cleanup always covers it and its tools; an interrupt stops the CLI's
process subtree. After every turn, and before the turn settles, the host
stops anything else left in its group (helpers a runtime detached from its
tree); if that cannot be confirmed, it ends its whole group and the supervisor
restarts it. A chat host therefore runs no subagent work. If a host dies, the supervisor reaps its group, other agents
keep running, and the host restarts within its budget. The kernel reports the
in-flight turn as saved if the host had already saved it, and otherwise saves
it as interrupted with what had streamed. Agent deletion fails, and leaves the
agent in place, if the host's group cannot be confirmed stopped. Memory calls
use the grants of the agent's active definition, not the host's claim. The chat panel shows
"Agent restarting" or, once the budget is spent, "Agent stopped" with a
Restart button (`shell:agent-process`, `shell:agent-restart` and the
`shell:agent-process-event` push).

The startup Seatbelt probe runs asynchronously, so it never blocks the
kernel's event loop.

## Module and bus contracts

A manifest declares identity, version, dependencies and provided/required
capabilities. The registry validates the dependency graph before loading.
Dependencies start first and stop last. Failed startup rolls back only modules
that successfully started. Modules clean up partial work if their own start
fails, and their stop methods must be idempotent. Health is `healthy`,
`degraded`, or `offline` (reported by the registry for unstarted modules).
Factories run in the kernel today. Future factories can proxy lifecycle calls
to a worker or process without changing the manifest.

The duplex bus uses versioned, schema-validated request, response and event
envelopes. Each private connection is bound to the peer that owns it. Request IDs
correlate replies. Invalid envelopes are ignored, requests time out, and channel
closure rejects outstanding calls. The renderer has a separate bridge for status and validated stop commands. It
cannot send arbitrary messages to agent hosts. The CPU demo runs on a worker
thread inside a subagent.

## Process controls

One process group belongs to each main agent. A manual stop sends TERM to
the group, escalates to KILL if it is still live, and cancels automatic
restart. An agent's validated `termGraceMs` setting defaults to 3000 ms and
applies to agents and subagents. Crash recovery checks that no live group
members remain before restarting, including when a signal probe fails for a
group that contains only zombies. An agent host that loses IPC kills its own
group, which includes its runtime CLIs. The agent's `maxRestarts` budget defaults to two and resets after 30
seconds of readiness. A manually stopped or exhausted agent can be restarted
from the UI or bus once cleanup is confirmed.

Each host owns a bounded FIFO backlog and tracks active subagents by opaque run
ID. On stop, it snapshots the target subtree within its own process group and
rechecks membership before escalation, retaining known descendants even if the
root exits early. A slot remains occupied until cleanup completes. This is
best-effort POSIX process tracking, not atomic containment of a process that
forks and reparents during a snapshot. Enumeration uses a small macOS libproc
helper (no setuid tools or sysmond) or Linux procfs. If enumeration fails, the
host still stops the root and any known descendants, retaining the slot until
their exit is confirmed. Whole-agent stop is the backstop for unknown descendants.
An optional wall-time timer starts when a run is launched and uses the same
subtree stop path.

There is no process resource sampling, telemetry or OS-level CPU/memory
limit. Storage and memory workers have V8 old-heap limits; these do not cap
native SQLite allocations, ArrayBuffers or total RSS. Native crashes in a
worker can still take down its containing Electron process. The skeleton targets
macOS and Linux, not Windows.

## Storage

One worker thread owns the only live SQLite connection and services requests
serially. Chat history leaves it a page at a time: `shell:chat-history` takes
an optional cursor and returns 50 turns, newest page first, oldest turn first
within a page, plus the cursor of the page before (the storage row of its
oldest turn, which a retry or a new turn never moves). The chat panel loads
the newest page on open and earlier pages as the user scrolls back. A worker keeps synchronous `node:sqlite` off the kernel loop and
reuses the same bundled Node entry and private typed bus without launching a
second application process. It is an execution boundary for trusted code, not
an OS sandbox. Electron takes a single-instance lock before starting modules.

The worker opens `agentos.db` under Electron’s userData directory and runs
`PRAGMA quick_check` before enabling writes. It uses WAL, foreign keys, a
1.5-second busy timeout and `synchronous=FULL` for durability. A failed
integrity check or migration leaves storage degraded until an explicit Retry
after repair. Worker crashes, IPC failures, a 60-second startup deadline or
three missed heartbeats trigger up to two automatic restarts, 500 ms apart;
the budget resets after 30 seconds of responsive service. Every failure closes
the bus and rejects pending calls. The old worker terminates before another
writer starts. The worker's V8 old heap is capped at 512 MiB.
The shell shows storage unavailable/recovered status, and inbox reads fail
while storage recovers. The recovery notice is dismissible and expires after
five seconds. Recovery reruns readiness checks, synchronizes agent
hosts and pokes due schedules. The startup screen reports exhausted budgets
and integrity/migration failures; activation stays unavailable while degraded.

Modules keep numbered, append-only SQL migrations in their own folders. The
storage worker registers those manifests and runs them in dependency order.
A `schema_migrations_<module>` ledger records each applied version and its
SHA-256 checksum. Missing or edited applied versions are refused, including
attempts to use an older schema catalog. Before any pending migrations, the
worker takes a consistent `VACUUM INTO` snapshot under userData’s
`storage-backups` directory. The whole pending batch and its ledger updates
commit in one transaction. If the process dies before commit, SQLite rolls it
back on reopen. Migrations must not contain transaction control statements.
The worker keeps the five most recent pre-migration snapshots. The trusted
kernel can also request a snapshot without supplying a path. Manual snapshots
and older, unclassified snapshots are not pruned. Automated restore is not
included.

Each module exposes typed operations backed by its own small repository of
prepared SQL statements. Plain SQL keeps ownership and transaction boundaries
visible without an ORM. There is no raw-SQL bus command, and agents and the
renderer get no database handles or paths. Repositories are trusted worker code,
so table ownership is a code boundary, not a SQLite permissions system.
The migrator rejects new tables outside their module’s prefix. The registry
uses `agent_` with an exception for the original v1 `agents` table.

The first repository stores registry agents and immutable definition revisions.
Creating a revision saves a draft without activating it. The caller supplies
the revision UUID. Retrying with that UUID and identical validated inputs
returns the original revision, including its creation time. Reusing the UUID
with different inputs is rejected. SQLite triggers reject updates and deletes
to revisions. Activation selects a revision of the same agent and updates its
enabled flag.

Deleting an agent (the card menu or Delete agent in the edit dialog, after an
in-app confirmation) stops its running turn and refuses new ones, then removes
the agent, all its revisions, chat sessions and turns in one transaction. The
revision delete trigger allows it only while the agent is listed in
`agent_deletions` inside that transaction. Afterwards the main process deletes
the revisions' avatar files and the agent's runtime state
(`runtime-turns/<agent>`, which holds the Codex credential copy) and moves its
app-created home folder (`agent-workspaces/<agent>`) to the macOS Trash. A
folder that contains a folder granted to any agent is never touched. If the
Trash step fails, the agent is still deleted and the app shows where the folder
stayed.

Writes and snapshot requests have no bus deadline. They wait for a reply or
worker disconnect. A disconnect does not tell the caller whether work committed
before the reply was lost. After storage restarts, retry a create with the
original UUID. Retrying a snapshot can produce another file. The storage
connection does not replay requests. Scheduler passes re-read persisted run
state and use a stable chat UUID for each run, so a delivery retry can reuse a
chat created before a lost reply. Usage polls take new readings, and task
archiving only updates rows that are still due.

The minimal v1 definition schema accepts name, kind (`main` or `delegated`)
and an optional opaque Keychain reference
ID. It rejects extra fields and raw credential parameters. Trusted callers
must keep secrets out of free-text fields and resolve references through the
future credential broker. Registry editing, account provisioning, activation
audit and reconciliation with live agent processes are not wired up yet.

## Inbox bounds and retention

Notification SQL touches only notification-owned data. Retention permanently
deletes read rows more than seven days after their creation (the stored delivery
timestamp) and keeps at most the newest 100 by delivery time and insertion ID.
The inbox stores a read flag, so an older unread row can expire as soon as it is
marked read. The storage worker also expires read rows at startup and once a minute.
Unread rows have no cap and are kept until read, including when their source
agent is deleted. The worker logs a warning when the unread count rises above
5,000. Notification migration 5 applies read
retention to existing rows and replaces the agent-deletion trigger from
migration 2. Databases predating migration 2 still run its original orphan
cleanup before migration 5. Rows that an earlier version discarded are only
available from a backup that still contains them. No automatic snapshot
restore is offered.

The inbox returns 50 items, with 280 UTF-16 code units of preview, ordered by
`(at DESC, id DESC)`. The next page uses that pair as a stable, exclusive cursor,
so equal timestamps and intervening arrivals/deletions cannot shift offsets.
Unread filtering runs in SQL. Each page carries the independent global unread
count and maximum insertion ID; bulk-read confirmation captures that ID, so
subsequent arrivals remain unread even with an older timestamp. Full text is
fetched by ID on open (`detail`); the existing source-only `open` remains
compatible. Reminders still reveal the full card in their chat.

Notification-only revision triggers cover insertion, read changes and deletion,
including agent deletion and retention. The storage worker checks the revision
after request batches and maintenance. Kernel invalidations coalesce over
100 ms and carry no content. The renderer refreshes the first page and any
older range the user already loaded. More history loads on request.
Recovery also invalidates the inbox and reports availability without sound.
Lost renderer events are caught up on remount or Retry; events are not a durable
replay log. The bell uses the global unread count, never the loaded page size.

## Architecture review checklist

- Record where each changed feature executes, including timers, SQL shaping,
  parsing and model calls; keep the placement table accurate at integration.
- Describe crash, disconnect and hang behavior, restart budgets, cleanup and
  degraded/recovered UI. Test that pending RPC cannot outlive a failed peer.
- Bound request queues, worker heaps, returned rows/text and event fan-out;
  measure synthetic growth and failure recovery without live user data.
- Keep migrations append-only and module-owned; test old-schema fixtures,
  restart idempotence, integrity and foreign keys, and disclose retention loss.
- Run v2 typecheck, lint/format and affected unit tests; Reviewer and Security
  cover trust boundaries, then QA checks the touched Electron flows.

## Next modules

Next modules are owner-scoped chat and identity,
task board, delegated execution and runtime adapters, then the engineering
publication gate. Give runtime adapters capability contracts and validate them
against a second runtime before adding transports.

See [Agent definitions](./agent-definitions.md) for registry and executor design.

TODO: Route the demo run command through a module-owned handler when another module needs a command route.

## Runtime accounts

AgentOS installs Claude Code and Codex from their stable vendor channels under
`<userData>/runtimes`. It verifies download size, vendor SHA-256, the pinned
Apple Developer ID certificate chain and Team ID of every Mach-O, and the
runtime version in a temporary empty HOME.
Version directories are immutable while the app runs. Each has a receipt,
and atomic `state.json` updates select the active and previous installations.
The supervised managed-runtimes process owns downloads, SHA-256, zstd/tar,
Apple signature verification, version probes and the six-hour check. It runs at
nice 10 in its own POSIX group. Version probes inherit that group, so stopping
the updater also reaps its probes. The kernel mirrors typed status and
detection, holds leases and brokers Electron's network transport so production
downloads keep macOS system proxy and Keychain-trusted certificate behavior.
The child pulls at most 64 KiB per typed reply, with at most four open requests;
main does no catalog parsing, hashing, extraction or file writes. Both sides
propagate cancellation, and child failure/stop aborts its native requests.
The broker expires abandoned requests after 30 seconds. Child failure leaves published runtimes and active
leases usable and reports updates unavailable; the supervisor restarts within
its budget. Check now can restart an updater whose budget was exhausted.
The network broker keeps Chromium networking available to the detached updater.
Moving requests to an Electron utility process would require a replacement for
the current supervisor's POSIX group cleanup of version probes.

Startup checks current first: a saved receipt must match each file's size,
device, inode, modification/change times and read-only mode, with no links or
extra files. The entrypoint and declared helpers also pass the pinned Apple
signature check before publication. Legacy receipts without file identities
require one full check.
Full hashing, signature checks for every Mach-O and probes run afterwards;
previous and staged versions are validated lazily. Failed integrity checks
withdraw that version, publish a fully verified previous version before network
repair, then repair the same version. Pinned files stay in place until their
leases are released. A version probe has 45 seconds. A timeout preserves an
already published runtime and retries after 30 seconds, two minutes and ten
minutes, with no further automatic retries until the next regular/manual check.

The managed process starts before the startup checklist. Detection waits up to
1.5 seconds for its first publication. Later detection changes coalesce into a
checklist refresh after any in-flight startup run; publications during that
refresh schedule another pass. Lease acquisition/release updates internal retention without pushing
install status to the renderer. Artifact downloads allow slow transfers while
aborting after 30 seconds without response headers or another body chunk;
one ranged resume is allowed. Catalog requests keep their separate time caps.

The first run installs in the background and can continue once at least one
runtime is ready and both install attempts have finished. Later checks run
at startup, about every six hours and on demand in System > Updates >
Runtimes. Clicking Update or Roll back activates the selected version for
subsequent turns. Existing turns hold their original verified path until
completion. Older installations are swept on startup. Terminal CLI binaries,
configs and sign-ins stay separate.

The runtimes module reports installed versions independently of account health. Its
SQLite tables contain account metadata, last check results, cached per-account
model/effort capabilities and defaults for new agents. The account ID is the
opaque credential reference. Claude OAuth setup tokens live in a per-account
file encrypted in the main process with Electron safeStorage, whose key lives
in the macOS Keychain. Codex uses a
dedicated, file-backed sign-in directory inside userData and does not import
the user's global CLI sign-in. Provider output stays in the kernel. Any
browser verification code that Claude requests is entered in a native prompt.

Codex reads account status and models over the app-server protocol. Claude Code
verifies the setup token with a one-turn, tool-free request, then reads the
CLI's streaming initialization model catalog. That verification may use a
small amount of Claude quota. A catalog failure is shown explicitly. A refresh
failure preserves any previous catalog for a still-verified account. There is
no static fallback for these runtimes. Sign-out deletes local credentials and
does not revoke the authorization on the provider's website.
Settings → Accounts can rename a connected profile. The label is stored on the
same account ID used by credentials, agent bindings and Usage history.

The shell only offers verified accounts for a detected runtime. Activation
checks the explicit account/model/effort binding again at save time.
Changing a default never changes a saved agent's account. Older agent revisions
without an account binding remain readable and are not given an account
automatically. Avatar previews use local object URLs, while validated clips
are copied into userData under the activated agent ID and video state.

## Account usage

Control Center is the empty startup page. System uses the same section navigation
as Settings, opens on Updates, and opens directly to Usage from the sidebar’s
Usage pill. The pill and Usage section read the same account history through the
authorized shell IPC.
Quota reads carry numeric metadata only. Claude reports subscription windows
during turns. Codex uses the connected profile’s app-server quota call.
Usage lists connected accounts by runtime and configured label. Personal Claude
accounts come first, followed by personal Codex and the remaining
accounts. Usage groups a default Claude profile with no reported plan with
personal Claude accounts. Default profiles come first within each group.
v2 supports Claude and Codex runtime accounts. Usage ignores legacy Gemini CLI
readings, which expire under the quota retention policy.
Codex is polled at five-minute intervals while the window is visible.
A failed poll leaves the account visible.
Codex quota reads skip accounts with active turns. A completed Codex turn
triggers a refresh, subject to a one-minute minimum interval.
A Codex account with a successful quota response explicitly reporting neither
window displays as unlimited until a later response provides quota readings.
Bar details and expanded account rows show the source, mapped account ID,
last reading, and last read attempt. A Claude attempt comes from a rate-limit
event in an AgentOS turn. Attempts and short, fixed failure reasons are kept
in memory. A reading becomes stale after one hour or when its reset time passes.

The storage worker retains one quota reading per account and window per five
minutes for 14 days. It stores reported token counts and provider-reported
estimated cost alongside the saved turn transaction. Charts aggregate those
counts over local calendar days. Quota polls do not add tokens, and v2 counts
only telemetry saved from its own turns. Values absent from a runtime’s
response stay unknown. v2 can capture a local profile named Claude-RL, but has no
Remote Lock runner connection to supply that account’s remote readings.

Chat prompts receive the latest quota snapshot for their attached account.
Native sessions are bound to their account.

### Renderer state and Settings updates

The renderer keeps chat transcripts and drafts in a store keyed by chat ID
(`renderer/chat-store.ts`). Only the chat panel and its header subscribe to
that chat; streamed deltas do not update the App root, sidebar, Usage page or
other agent panels. The shell reads the store imperatively when navigating.
Usage groups the baseline history reply once per snapshot and shares the latest
readings between its memoized sidebar pill and page. Allowance charts retain
all readings, gaps and rejected values in two SVG paths per chart, rather than
one DOM element per reading. History storage and service APIs are unchanged.
Quota meters and source freshness on the page and sidebar follow a local wall
clock, waking at resets, one-hour age expiry or once a minute, without fetching
Usage. The clock stops on unmount or snapshot replacement. Charts remain anchored
to the snapshot fetch time, and both chart components skip clock-only updates.

Runtime accounts stay in the kernel. A composition adapter
(`main/runtime-account-events.ts`) publishes content-free, typed
`shell:runtimes-changed` invalidations after account writes, account checks,
CLI detection and sign-in progress. Settings subscribes before reading the
initial state and coalesces overlapping reads. Idle Settings does not poll;
only an active sign-in retains a 2.5-second progress fallback, stopped on
completion, error or unmount. Repeated identical state does not update the
shell. Managed lease updates with unchanged CLI detection do not invalidate
account state.

The renderer's message chime shares the existing WebAudio player and its
AudioContext. Its narrow `shell:chat-unread` request validates the sender and
both UUIDs in the kernel, then asks the storage worker for the count in that
owned chat of an active project. It returns only a boolean; the chime no longer
loads full chat and project lists. The agent-wide unread API remains unchanged.
