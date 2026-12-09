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

A manifest declares identity, version, dependencies, provided/required
capabilities, placement (in-process, worker thread, or process), and bounded
restart policy. The registry rejects missing dependencies, cycles, and missing
capabilities in the dependency closure. Load, start and stop have explicit
lifecycles. Dependencies start first and stop last. The composition root supplies
trusted factories. The skeleton ships an in-process lifecycle coordinator for
the supervised echo processes. Future remote module factories can proxy lifecycle
over IPC or a MessagePort. No filesystem discovery or third-party plugin loading.

The duplex bus uses versioned, schema-validated request, response and event
envelopes. Each private connection is bound to the peer that owns it. Request IDs
correlate replies. Invalid envelopes are ignored, requests time out, and channel
closure rejects outstanding calls. The renderer has a separate bridge for status and validated stop commands. It
cannot send arbitrary messages to agent hosts. The CPU demo runs on a worker
thread inside a subagent.

## Process controls

One process group belongs to each main agent. A manual agent stop sends TERM
to that group and escalates to KILL after a short grace period. It disables
automatic restart. A crashed host gets the same group cleanup before a bounded
restart. Neither path signals other agent groups.

Each host owns a bounded FIFO backlog and tracks active subagents by opaque run
ID. A stop request targets a direct child in that host, not a caller-supplied
PID or the whole group. An optional wall-time timer starts when a child is
launched and uses that same child stop path. The next queued run starts only
when a slot opens. The demo subagents have no child processes of their own.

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
