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

| Field                    | Type and recommendation                                                                                                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity and entry point | Name, colour, optional managed avatar ID, and `main` or `delegated`. Only main agents get a persistent host and chat inbox.                                                                                                                                              |
| Persona                  | System prompt text. Compose it with host-owned rules and pinned skills. Text is never a permission grant.                                                                                                                                                                |
| Runtime                  | Adapter ID, account ID, model ID and optional effort. A parent may override runtime/model/effort for a run only within its explicit allowlist. Resolve the effective account for the selected runtime in the same execution boundary. No fallback to a personal account. |
| Execution                | Tagged union: `local`, `sandboxed { isolationPolicyId }`, `remote { runnerId }`. The executor validates profile-specific settings. A delegated definition's profile constrains where it can run. Scheduling in a different boundary is not an implicit fallback.         |
| Workspace and grants     | Workspace ID, root IDs with read/write modes, network policy ID, and tool group IDs. Roots resolve on the execution machine. Protect control paths where the boundary can enforce it.                                                                                    |
| Memory                   | Private scope ID, protection mode (standard or sealed) and explicit shared-scope read/write grants. Default to private, no sharing. Chat, tasks and history also use the stable owner ID.                                                                                |
| Skills                   | Ordered, version-pinned skill IDs. Skill text is context. Any tool access it needs must already be granted.                                                                                                                                                              |
| Delegation               | Role IDs, maximum depth, concurrent and queued runs, optional default wall-time timeout, and allowed runtime overrides. Default to no delegation.                                                                                                                        |

Validate twice. The registry checks strict shapes, limits, references and
compatibility at save/activation, including supported model/effort combinations,
role kind, root modes, scope ownership and whether the executor can enforce the
requested policies. Activation checks provisioned resources and health again.
At admission and use, brokers recheck caller identity, current grants and
resource bindings. Validate filesystem operations at the enforcing boundary,
including link traversal and protected paths. Full native local access cannot
make same-login files tamper-proof. Unsupported, missing or locked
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
  agent. This is crash isolation, not a filesystem sandbox. The local access
  policy is a separate decision below.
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

| Change                                                                              | Apply                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, colour or avatar                                                              | UI immediately. If injected into context, use on the next turn.                                                                                                                                                                 |
| Prompt, skills, delegation defaults, model/effort                                   | Next turn or new delegation at a safe point. Start a fresh adapter session if it cannot apply the change cleanly. Do not reuse native context that would replay retired instructions.                                           |
| Executor, runtime adapter, account, local access mode, workspace roots or OS policy | Quiesce admissions, drain at a safe point, then replace the host or remote worker. Do not report the desired revision as running until readiness.                                                                               |
| Revocation or narrowing of access                                                   | Deny new use at brokers immediately. Cancel affected queued and active runs and replace processes that still hold native grants. Show revocation as pending until containment is confirmed, including when a runner is offline. |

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
   supported. Show effective access, including any native access outside roots.
5. **Review and activate.** Show the diff, restart or cancellation impact and
   failed checks. Save disabled if provisioning is incomplete. Activation is
   explicit. Editing reuses the same screens and adds history and rollback.

## Local profile: access scope (to be decided)

Local means execution on the AgentOS host under Bogdan's login. It does not by
itself say which files or capabilities the agent can reach.

- **A. Full user access.** Native operations run with the app user's OS
  privileges, guarded only by the runtime CLI's permission mode. This is the
  simplest setup, but workspace roots are not a native security boundary.
- **B. Declared roots.** Enforce the workspace roots and any extra roots Bogdan
  grants in the UI through the runtime sandbox, using Codex sandbox settings or
  Claude Code sandbox settings as applicable. Show read and write scope
  separately. A shell sandbox is not enough on its own. For example, Claude
  Code's native file tools, MCP and hooks run outside its Bash sandbox.
  Constrain or disable uncovered paths and unsandboxed retries. Reject a
  configuration if the adapter cannot enforce the promised scope.
  See [Claude Code sandbox coverage](https://code.claude.com/docs/en/sandboxing).
- **C. Hybrid (recommended).** Use B by default, with a per-agent **Full access**
  toggle that only Bogdan can set in the authenticated UI. Turning it on
  explicitly opts into A and shows what stops being constrained. Audit the
  change and replace the process before it applies. Brokered AgentOS tools still
  require their own grants. This keeps day-to-day work scoped while allowing
  deliberate host-wide work without making it the default.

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
