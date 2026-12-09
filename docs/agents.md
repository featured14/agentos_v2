# Agent definitions in AgentOS v2

**Proposed decision.** Store agents as versioned data managed in the app. A main
agent and a delegated role use the same schema. The difference is how they're
admitted, not a second registry. A data record chooses an installed executor and
runtime adapter. It cannot install executable code or grant itself authority.
This extends the [core architecture](./architecture.md). The echo module remains
a demo.

## Definition and authority

Keep stable agent IDs separate from immutable revisions. Store the schema
version, revision ID, author, timestamp and reason with each revision. An agent
has an active revision and a separate enabled/disabled state. Names are labels,
not identifiers for routing, credentials or memory.

| Field                    | Type and recommendation                                                                                                                                                                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity and entry point | Name, colour, optional managed avatar ID, and `main` or `delegated`. Only main agents get a persistent host and chat inbox.                                                                                                                                                                        |
| Persona                  | System prompt text. Compose it with host-owned rules and pinned skills. Text is never a permission grant.                                                                                                                                                                                          |
| Runtime                  | Adapter ID, account ID, model ID and optional effort. A parent may override runtime/model/effort for a run only within its explicit allowlist. Resolve the effective account for the selected runtime in the same execution boundary. No fallback to a personal account.                           |
| Execution                | Tagged union: `local { accessMode: workspace or full }`, `sandboxed { isolationPolicyId }`, `remote { runnerId }`. The executor validates profile-specific settings. A delegated definition's profile constrains where it can run. Scheduling in a different boundary is not an implicit fallback. |
| Workspace and grants     | Workspace ID, root IDs with read/write modes, network policy ID, and tool group IDs. Roots resolve on the execution machine. Control paths are never grantable.                                                                                                                                    |
| Memory                   | Private scope ID, protection mode (standard or sealed) and explicit shared-scope read/write grants. Default to private, no sharing. Chat, tasks and history also use the stable owner ID.                                                                                                          |
| Skills                   | Ordered, version-pinned skill IDs. Skill text is context. Any tool access it needs must already be granted.                                                                                                                                                                                        |
| Delegation               | Role IDs, maximum depth, concurrent and queued runs, optional default wall-time timeout, and allowed runtime overrides. Default to no delegation.                                                                                                                                                  |

Validate twice. The registry checks strict shapes, limits, references and
compatibility at save/activation, including supported model/effort combinations,
role kind, root modes, scope ownership and whether the executor can enforce the
requested policies. Activation checks provisioned resources and health again.
At admission and use, brokers recheck caller identity, current grants and
resource bindings. Validate filesystem operations at the enforcing boundary,
including link traversal and protected paths. Unsupported, missing or locked
dependencies block execution with an actionable status.

A run's authority is the intersection of its definition, the parent run's
effective grants (if delegated), the workspace/account bindings and the
executor's enforceable ceiling. Check tool discovery **and** dispatch. Brokered
worktree, test or network operations must enforce the same boundary. A role is
never an escape to a more privileged executor. When delegation ships, children stay on the parent's
execution machine and in its supervision boundary. A local host can
launch a narrower sandboxed child only if its executor supports that composition
inside the same group. Reject unsupported combinations.

Only Bogdan can activate a definition or change its grants through an
authenticated settings path. Agent tools may propose text or a draft, but cannot
activate, approve or mutate referenced accounts, roots, policies or tool groups.
Audit effective permission changes, including changes to those references, with
actor, time, target and before/after grants. Do not let an editable referenced
object silently change an active definition's authority. Treat prompt/skill
edits as behavior changes, not policy edits.

Account IDs refer to provisioned account records. Those records contain opaque
Keychain references or identify a dedicated runtime sign-in on the execution
machine. Resolve secrets only in the trusted launch or broker path, never in the
renderer, prompts, definition history, exports, logs or audit payloads. Scope
credentials and environment to the actual adapter. Pairing keys remain in each
machine's Keychain. Remote provider sign-in lives on the runner. A missing or
revoked credential cannot fall back to another account.

## Module and execution boundaries

- **Agent registry** owns draft validation, revisions, the active pointer, audit
  and effective config resolution. The storage module owns SQLite and atomic
  writes. Publish activation from its transactional outbox so supervision can
  reconcile on replay. The settings bridge exposes narrow typed commands, not
  DB access.
- **Core supervisor** reconciles desired and running revisions at startup and
  after activation, using versioned IPC. It resolves the executor via the
  module registry, owns lifecycle and status, and does not interpret prompts or
  runtime flags. Add profiles as trusted modules with schema and lifecycle
  contracts, not hard-coded agent names. Missing modules leave agents blocked.
- **Executors** provision, start, stop and report on the process boundary. A
  **local** executor launches one host child and POSIX process group per main
  agent and applies the Seatbelt policy below. The process group is for
  supervision, not access control.
- **Sandboxed executor** launches the agent host and its runtime descendants
  under a per-agent Seatbelt policy via `sandbox-exec`, using Bogdan's existing
  macOS login. No separate OS user. Use dedicated runtime credentials and
  config/state directories, a clean environment, and allow only required paths,
  network access and system services. Keep brokered operations within the same
  grants. Separate directories organize credentials but are not an isolation
  boundary. The login UID and its Keychain remain shared, so explicitly restrict
  credential and IPC access and check that trusted helpers cannot act outside
  the policy on the agent's behalf. This is not equivalent to a separate user
  or VM. `sandbox-exec` is deprecated (see `man sandbox-exec`). Verify allowed
  and denied operations with each supported macOS/runtime combination. Refuse
  launch if the policy is unavailable or required restrictions cannot be
  verified. Never fall back to local execution.
- **Remote executor** launches a dedicated local proxy child per main agent.
  A mutually authenticated paired runner over Tailscale launches that agent's
  actual process group and children on the other machine. Require fresh v2
  pairing, with no reuse of v1 pairings. A new runner protocol is fine. The host owns chat,
  history, memory and tasks, and sends only bounded turn context and scoped
  tool grants. The runner resolves its own workspaces and credentials and
  enforces launch and stop. A local kill stops the proxy, not the remote group.
  Use acknowledged cancellation and a renewable runner-side lease so lost
  connectivity cannot leave indefinite work. Show stop as unconfirmed until
  acknowledged or reconciled. Use stable run IDs and do not duplicate work
  after an uncertain launch. The first remote release can fail interrupted turns on lease expiry.
- **Runtime adapters** handle model/effort validation, prompt and session
  transport, streaming and tool support, inside the executor's boundary. The
  same adapter may work with multiple executors. The adapter does not decide
  workspace or data access. If a runtime can't keep protected history out of
  native persistence, use scoped replay without native resume or refuse it.

Main agents own bounded queues and run slots, with optional per-run wall-time
timeouts as in core. A role has a separate process per admitted run, not a
permanent daemon. No CPU/RSS enforcement or telemetry in this design.

## Revisions and live changes

Save drafts without affecting running agents. Activation atomically updates the
active pointer and audit, and the UI shows desired versus applied revision.
Pin the main and role revisions and resolved runtime selection at run admission,
record them on the run, and revalidate queued work at launch. Incompatible
queued work must be resubmitted. Keep edits from altering a prompt mid-turn.

| Change                                                                                              | Apply                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, colour or avatar                                                                              | UI immediately. If injected into context, use on the next turn.                                                                                                                                                                 |
| Prompt, skills, delegation defaults, model/effort                                                   | Next turn or new delegation at a safe point. Start a fresh adapter session if it cannot apply the change cleanly. Do not reuse native context that would replay retired instructions.                                           |
| Executor, runtime adapter, account, local access mode, workspace roots, network grants or OS policy | Quiesce admissions, drain at a safe point, then replace the host or remote worker. Do not report the desired revision as running until readiness.                                                                               |
| Revocation or narrowing of access                                                                   | Deny new use at brokers immediately. Cancel affected queued and active runs and replace processes that still hold native grants. Show revocation as pending until containment is confirmed, including when a runner is offline. |

Rollback creates a new revision from an old snapshot, with current validation
and a permission diff. Restoring a broader grant requires explicit approval.
Rollback neither restores revoked credentials nor recovers prior data access.
On failed application, show the error and keep the agent blocked. Never
automatically resurrect a superseded grant.

## Create and edit in the app

1. **Choose a starting point.** Pick Personal assistant, Sandboxed work agent,
   Remote agent, Developer subagent or Blank. In MVP, offer only Personal
   assistant and Blank for one local main agent. Presets prefill prompts and
   defaults, never authorize accounts, directories or sharing. Copy the preset
   into a draft so template updates don't change existing agents.
2. **Identity and role.** Set name, colour and avatar, select chat agent or
   delegated role, and edit the persona.
3. **Execution and account.** Select the profile and runtime/model/effort.
   Sign in to a dedicated account or choose an eligible one. For remote, pair
   or select an already paired v2 runner and check supported capabilities. Show the
   actual execution machine and account before continuing.
4. **Access.** Select roots and read/write modes, network and tool grants,
   memory protection and sharing, skills, and delegate roles and limits as
   supported. Show the default local roots and the **Full access** toggle,
   including what broadens and what stays blocked.
5. **Review and activate.** Show the diff, restart or cancellation impact and
   failed checks. Save disabled if provisioning is incomplete. Activation is
   explicit. Editing reuses the same screens and adds history and rollback.

## Local profile: hybrid access

Local runs on the AgentOS host under Bogdan's macOS login. **Workspace-only**
is the default. Project data access is limited to the agent's home folder,
linked project worktrees and extra roots Bogdan grants in the app, with
explicit read/write modes. The per-agent **Full access** toggle broadens
filesystem access to what Bogdan's login can normally reach, subject to the
same protected-path and service restrictions. Only Bogdan can change it in the
app. Audit the change and replace the process to apply it. The toggle does not
grant unrestricted network, tools, system services or elevated OS privileges.

**Always protected.** Both modes deny runtime access to app settings, the DB
and its sidecars, definitions, credential stores and the app's privileged
control endpoints. Resolve and verify roots and exclusions on the host,
including aliases and link traversal. Keep protected data out of agent-owned
state, inherited file descriptors and environment variables. Only trusted app
components fetch secrets from Keychain. Where a CLI must authenticate itself,
give it only its selected account's scoped sign-in material, never access to
the backing credential store. Temperature, fans, displays and battery are
read-only tools from a **system module**, granted per agent and checked at
dispatch. Do not grant raw hardware or telemetry interfaces for those tools.

**One outer policy for every runtime.** The local executor generates a per-agent
Seatbelt profile from effective grants and applies it with `sandbox-exec` before
starting any runtime code. Claude, Codex, Gemini/agy, Grok and future runtimes
use the same boundary. A CLI's own sandbox or permission mode is an optional,
narrower inner layer. Shells, hooks, MCP servers and other subprocesses must
remain confined as descendants. Any helper launched separately must enter an
equivalent or tighter policy through the executor. Deny access to external
launchers and privileged services that would do work outside that boundary.
Brokered tools must independently enforce the same grants.

**Adapter contract.** Each versioned adapter declares the executable and
helper entry points, required read/execute paths (including libraries and
toolchains), writable config/cache/temp/session paths, and required outbound
hosts and ports by purpose (provider API, sign-in or optional features).
Declare any required local sockets or services too. The executor resolves and
validates declarations, approves only the minimum runtime dependencies and
intersects requests with the applicable grants. Declarations do not grant
access. Provision per-agent, per-runtime/account state directories and point
the CLI at them through explicit flags or a minimal environment. Do not
expose the user's global CLI config or writable shared caches as runtime
dependencies. Keep binaries and policy inputs under trusted app control.

**Network.** Default-deny direct egress and inbound listeners in both modes.
Allow required provider traffic and optional destinations only through the
effective network policy. For hostname grants, use a scoped app-managed egress
broker that validates the actual destination (including after redirects), with
Seatbelt limiting runtimes to the broker endpoint. Do not treat a DNS lookup
translated into an IP rule as a hostname guarantee. Disable undeclared
telemetry and self-updates. If a runtime cannot use the enforced route, do not
enable it under that policy.

**Release gate.** Seatbelt is a same-login restriction, not a separate user or
VM, and `sandbox-exec` is deprecated (see `man sandbox-exec`). Verify containment
for each supported macOS/runtime combination in both modes, including
descendants, protected files and control IPC, credential access, and egress.
Refuse activation if a required restriction cannot be enforced. Never retry
without the outer policy.

## Data trust and coordination

Treat external content, runner output and shared artifacts as data. Carry
provenance across queues, replay, summaries and delegation. Reading content
confers no authority to act. Enforce memory scope checks before indexing,
retrieval and recall. Sealed data stays encrypted at rest under its owner's key
and out of shared plaintext indexes. Locked scopes fail closed.

There is no agent-to-agent direct messaging in v2. Agents coordinate through
the task board, explicitly shared memory scopes, delegation and reports. If
direct messaging is ever added, it must be unrestricted and actionable.
v1's restricted, non-actionable channel produced chit-chat and token use
without useful coordination.

## Rollout and v1 import

**MVP.** Ship the registry, create/edit flow and local execution for exactly
one active local main agent. Defer delegated roles and all sandboxed and remote
activation. Their schemas and executor contracts describe the target design,
not MVP UI choices.

**Later.** Add delegated roles, same-login sandboxed execution and freshly
paired remote execution. Gate each executor on its containment and lifecycle
checks.

**v1 import placeholder.** No importer in MVP. Revisit definition migration
later. Sealed memory and history import are out of scope for now and will be
discussed when migration is planned.
