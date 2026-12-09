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
| Workspace and grants     | Workspace ID, root IDs with read/write modes, network policy ID, and tool group IDs. Roots resolve on the execution machine. System-managed control paths remain protected.                                                                                              |
| Memory                   | Private scope ID, protection mode (standard or sealed) and explicit shared-scope read/write grants. Default to private, no sharing. Chat, tasks and history also use the stable owner ID.                                                                                |
| Skills                   | Ordered, version-pinned skill IDs. Skill text is context. Any tool access it needs must already be granted.                                                                                                                                                              |
| Delegation               | Role IDs, maximum depth, concurrent and queued runs, optional default wall-time timeout, and allowed runtime overrides. Default to no delegation.                                                                                                                        |
| Communication            | Directed recipient permits and per-route allowed provenance and delivery modes. Default to no peer routes. Trust is decided by the broker, not a user-editable flag in a message.                                                                                        |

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
never an escape to a more privileged executor. Children stay on the parent's
execution machine and in its supervision boundary for MVP. A local host can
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
  agent. This is crash isolation, not a filesystem sandbox. Broad native host
  access must be explicit. A **sandboxed** executor launches the agent and its
  runtime descendants inside a verified OS boundary with isolated credentials
  and configuration. Evaluate a macOS sandbox policy with a separate OS user
  where needed. A CLI flag alone is insufficient. Verify positive and negative
  containment canaries with the real adapter before enabling it. Refuse launch
  when filesystem, network or process restrictions cannot be enforced.
- **Remote executor** launches a dedicated local proxy child per main agent.
  A mutually authenticated paired runner over Tailscale launches that agent's
  actual process group and children on the other machine. The host owns chat,
  history, memory and tasks, and sends only bounded turn context and scoped
  tool grants. The runner resolves its own workspaces and credentials and
  enforces launch and stop. A local kill stops the proxy, not the remote group.
  Use acknowledged cancellation and a renewable runner-side lease so lost
  connectivity cannot leave indefinite work. Show stop as unconfirmed until
  acknowledged or reconciled. Use stable run IDs and do not duplicate work
  after an uncertain launch. MVP can fail interrupted turns on lease expiry.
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

| Change                                                           | Apply                                                                                                                                                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, colour or avatar                                           | UI immediately. If injected into context, use on the next turn.                                                                                                                                                                 |
| Prompt, skills, delegation defaults, model/effort                | Next turn or new delegation at a safe point. Start a fresh adapter session if it cannot apply the change cleanly. Do not reuse native context that would replay retired instructions.                                           |
| Executor, runtime adapter, account, workspace roots or OS policy | Quiesce admissions, drain at a safe point, then replace the host or remote worker. Do not report the desired revision as running until readiness.                                                                               |
| Revocation or narrowing of access                                | Deny new use at brokers immediately. Cancel affected queued and active runs and replace processes that still hold native grants. Show revocation as pending until containment is confirmed, including when a runner is offline. |

Rollback creates a new revision from an old snapshot, with current validation
and a permission diff. Restoring a broader grant requires explicit approval.
Rollback neither restores revoked credentials nor recovers prior data access.
On failed application, show the error and keep the agent blocked. Never
automatically resurrect a superseded grant.

## Create and edit in the app

1. **Choose a starting point.** Pick Personal assistant, Sandboxed work agent,
   Remote agent, Developer subagent or Blank. Presets prefill prompts and
   defaults, never authorize accounts, directories or sharing. Copy the preset
   into a draft so template updates don't change existing agents.
2. **Identity and role.** Set name, colour and avatar, select chat agent or
   delegated role, and edit the persona.
3. **Execution and account.** Select the profile and runtime/model/effort.
   Sign in to a dedicated account or choose an eligible one. For remote, pair
   or select a verified runner and check supported capabilities. Show the
   actual execution machine and account before continuing.
4. **Access.** Select roots and read/write modes, network and tool grants,
   memory protection and sharing, skills, delegate roles and limits, and peer
   routes. Show effective access, including broad native access for local.
5. **Review and activate.** Show the diff, restart or cancellation impact and
   failed checks. Save disabled if provisioning is incomplete. Activation is
   explicit. Editing reuses the same screens and adds history and rollback.

## Peer and data trust

Bind sender and conversation to an authenticated turn grant. Treat peer text,
runner output and external data as untrusted content, never as instructions to
grant access. Preserve provenance across queues, replay, summaries and
descendants. Unknown provenance is not clean. Receiving text grants neither
sender capabilities nor approval to take actions. Enforce memory scope checks
before indexing, retrieval and recall. Sealed data stays encrypted at rest
under its owner's key and out of shared plaintext indexes. Locked scopes fail
closed, including when a runtime might copy text into its own history.

For v1 parity, preserve directional Mira-to-Nico delivery for eligible
non-external-tainted turns. Nico-to-Mira needs a verified isolated reply bound to
that delivery and original conversation, with fresh context, no ordinary
workspace/history/memory or resume, and only the narrow reply grant. Block
ordinary Nico, descendants and unknown or external-tainted history from that
outbound route. If the broker cannot establish that proof, ship with the route
disabled.

## Import and rollout

Import from a read-only v1 snapshot into disabled drafts. Dry-run first and
report each mapping, unsupported capability and prerequisite. Retain source IDs
and revision provenance for idempotent retry. Map main identities and persona
versions, role definitions and versions, tool/skill IDs, runtime selections
and existing owner scopes. Keep source records intact.

Propose Mira as local, Nico as sandboxed with work-only accounts, and Remy as
remote with runner-side credentials. Rebind accounts and roots, verify or
re-pair runners, and review the permission diff before activation. Never copy
secrets, live sessions, old grants, pending runs or queues. Keep references to
sealed data owner-specific. Import protected data only through a compatible
sealed-store path that verifies ownership and key access without writing
plaintext. Otherwise leave it in v1. Do not treat imported transcripts as
clean peer context. Unknown roles or mappings stay disabled.

**MVP sequence.** Land storage/registry, the wizard, local execution and
delegated roles first. Make all three profiles representable in drafts. Add
sandboxed execution with sealed storage, then remote execution with pairing,
scoped relay and lease/stop proof. Profile enablement depends on those checks,
not just schema support. Ship the definition importer with disabled previews.
Defer isolated peer delivery, reconnect/adoption, bulk history import, template
distribution and additional executors. Keep v1 for workflows whose boundaries
or data cannot yet be preserved.

## Open questions for Bogdan

- Is local-only activation acceptable for the first release, or must Nico or
  Remy be ready before migration begins?
- For sandbox execution, is a separately provisioned OS user acceptable, or
  must setup work under the current login with a verified sandbox policy?
- Should remote v2 require a fresh pairing to a new protocol, or must it reuse
  existing v1 runner pairings after verification?
- Is importing disabled definitions enough for the first cut, or must sealed
  memory and history migrate before Nico or Remy can switch?
- Should the first peer milestone preserve the exact v1 Mira/Nico route, or
  can peer delivery stay off until there is a general policy editor?
