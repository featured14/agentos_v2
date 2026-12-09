# AgentOS v2 core

```text
React status window → sandboxed preload → Electron kernel
                                           ├─ module registry and lifecycle
                                           └─ process supervisor
                                                ├─ IPC → agent A (POSIX group A)
                                                │         └─ demo run children
                                                └─ IPC → agent B (POSIX group B)
                                                          └─ demo run children
```

The kernel owns composition, lifecycle and the status and stop endpoints. The
first feature module is the echo demo. Agents execute in separate Node-mode
children, not Electron utility processes, because Node spawn supports detached
POSIX process groups. Subagents inherit the agent's group.
There is no shared application state between agent hosts. This is crash isolation for trusted code, not an OS security sandbox. Processes that
change groups or sessions can escape group cleanup. Do not onboard
untrusted executables on this basis.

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
group. The agent's `maxRestarts` budget defaults to two and resets after 30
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

There is no resource sampling, telemetry, throttling or CPU/memory enforcement.
If needed, resource limits can be added later as a module. The skeleton targets
macOS and Linux, not Windows.

## Storage and next modules

No SQLite in the demo. A future storage module owns a single SQLite connection
and serialized writes in a dedicated process, away from Electron and agent
loops. It owns WAL, migrations, scope checks and transactional outbox writes.
Agents receive narrowly scoped capabilities over IPC, never DB handles or paths.

Next modules are owner-scoped chat and identity, durable storage and recovery,
task board, delegated execution and runtime adapters, then the engineering
publication gate. Give runtime adapters capability contracts and validate them
against a second runtime before adding transports.

See [Agent definitions](./agent-definitions.md) for registry and executor design.

TODO: Route the demo run command through a module-owned handler when another module needs a command route.
