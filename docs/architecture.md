# AgentOS v2 core

```text
React status window → sandboxed preload → Electron kernel
                                           ├─ module registry and lifecycle
                                           └─ supervisor + resource governor
                                                ├─ IPC → agent A (POSIX group A)
                                                │         └─ demo run children
                                                └─ IPC → agent B (POSIX group B)
                                                          └─ demo run children
```

The kernel owns composition, lifecycle and the read-only status endpoint. The
first feature module is the echo demo. Agents execute in separate Node-mode
children, not Electron utility processes, because Node spawn supports detached
POSIX process groups and explicit V8 flags. Subagents inherit the agent's group.
There is no shared application state between agent hosts. This is crash and
resource isolation for trusted code, not an OS security sandbox. Processes that
change groups or sessions can escape accounting and cleanup. Do not onboard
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
closure rejects outstanding calls. The renderer has a separate read-only bridge
and cannot put messages on agent channels. The CPU demo runs in a worker thread inside a subagent, so neither the host
nor the subagent control loop executes the busy work.

## Resource governor

The POSIX backend samples aggregate process group RSS and cumulative CPU time
using asynchronous ps snapshots. CPU is expressed in percent of one logical CPU.
Queue admission and wall timers live in the agent host. The kernel monitor lives
outside the group it supervises. A crash or resource violation ends the affected
generation and clears its queue. A bounded restart policy starts a fresh
generation only after group cleanup. Other agents keep running.

| Limit           | Enforcement                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Concurrent runs | Synchronous admission, bounded FIFO backlog, reject overflow                                                           |
| Run wall time   | Timer from admission, TERM then KILL of the affected group if a run expires                                            |
| Group RSS       | Sampled threshold, TERM then KILL of group. Includes shared pages per process and can miss spikes                      |
| Group CPU       | Sampled threshold, lower scheduling priority where possible, then terminate on sustained excess. Not an absolute quota |
| Node heap       | V8 old-space cap per Node child. Not a total-memory cap                                                                |
| Shutdown        | TERM then KILL and verify group cleanup before restart. No guarantee if the kernel itself dies unexpectedly            |

The backend boundary is sampling, priority adjustment and group signaling. A
Linux cgroups implementation can substitute kernel-enforced CPU and memory
limits. The skeleton targets macOS and Linux, not Windows.

## Storage and next modules

No SQLite in the demo. A future storage module owns a single SQLite connection
and serialized writes in a dedicated process, away from Electron and agent
loops. It owns WAL, migrations, scope checks and transactional outbox writes.
Agents receive narrowly scoped capabilities over IPC, never DB handles or paths.

Next modules are owner-scoped chat and identity, durable storage and recovery,
task board, delegated execution and runtime adapters, then the engineering
publication gate. Give runtime adapters capability contracts and validate them
against a second runtime before adding transports.
