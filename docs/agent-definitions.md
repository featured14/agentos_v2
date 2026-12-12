# Agent definitions in AgentOS v2

**Proposed decision.** Store agents as versioned data managed in the app. A main
agent and a delegated role use the same schema. The difference is how they're
admitted, not a second registry. A data record chooses an installed executor and
runtime adapter. It cannot install executable code or grant itself authority.
This extends the [core architecture](./architecture.md). The setup wizard saves and
activates a revision without starting the agent.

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
| Workspace and grants     | Workspace ID, root IDs with read/write modes, and tool group IDs. Roots resolve on the execution machine. Control paths are never grantable.                                                                                                                                                       |
| Memory                   | Private scope ID, explicit shared-scope read/write grants. Default to private, no sharing. Chat, tasks and history also use the stable owner ID.                                                                                                                                                   |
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

For delegated runs, intersect filesystem and tool grants with the
parent's effective grants and the executor's enforceable limits. Check tool
discovery and dispatch, including brokered worktree and test calls.
The child's account and memory scopes are its own Bogdan-approved bindings.
Never inherit the parent's credentials or private or sealed memory. A role
cannot switch to a more privileged executor. Keep children on the parent's
execution machine and in its supervision boundary, or reject the combination.

Only Bogdan can activate a definition or change its grants through the app's
settings UI. Saving never asks for Touch ID or another native confirmation,
including when it turns **Full access** on. Deny
`appleevent-send` and synthetic event posting in the executor policy in both
modes. Agent tools may propose text or a draft, but cannot activate, approve or
mutate referenced accounts, roots, policies or tool groups.
Audit effective permission changes, including changes to those references, with
actor, time, target and before/after grants. Do not let an editable referenced
object silently change an active definition's authority. Treat prompt/skill
edits as behavior changes, not policy edits.

Account IDs are opaque credential references, never secret values. Claude
credentials are encrypted in the main process with Electron safeStorage, whose
key lives in the macOS Keychain. Codex credentials stay in isolated per-account
sign-in directories. Seatbelt
cannot restrict Keychain access by item. Deny agent access to `securityd` and
Keychain files, including `~/Library/Keychains`. Only the trusted host retrieves
credentials. Supply only the selected account's credential at launch, for
example via `CLAUDE_CODE_OAUTH_TOKEN` or a credential file in a dedicated per-agent
`CODEX_HOME`. **An agent can read its own runtime credential.** Do not expose
other agents' credential directories, even under Full access. Never put secrets
in the renderer, prompts, revisions, exports, logs or audit payloads. Pairing
keys stay in each machine's Keychain and remote provider sign-in stays on the
runner. Never fall back to another account.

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
  **local** executor starts one agent host and process group per main agent. A
  trusted launcher starts each runtime in that group with the Seatbelt policy
  below. The process group is for
  supervision, not access control.
- **Sandboxed executor** uses the same trusted launcher and a stricter per-agent
  Seatbelt policy, under Bogdan's existing macOS login. No separate OS user. Use dedicated runtime credentials and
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
  enforces launch and stop.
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

| Change                                                                              | Apply                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, colour or avatar                                                              | UI immediately. If injected into context, use on the next turn.                                                                                                                             |
| Prompt, skills, delegation defaults, model/effort                                   | Next turn or new delegation at a safe point. Start a fresh adapter session if it cannot apply the change cleanly. Do not reuse native context that would replay retired instructions.       |
| Executor, runtime adapter, account, local access mode, workspace roots or OS policy | Quiesce admissions, drain at a safe point, then replace the host or remote worker. Do not report the desired revision as running until readiness.                                           |
| Revocation or narrowing of access                                                   | Deny new use at brokers immediately. Cancel affected queued and active runs and replace processes that still hold native grants. Show revocation as pending until containment is confirmed. |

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
4. **Access.** Select roots and read/write modes, tool grants, memory sharing,
   skills, and delegate roles and limits as supported. Show the default local
   roots and the **Full access** toggle,
   including what broadens and what stays blocked.
5. **Review and activate.** Show the diff, restart or cancellation impact and
   failed checks. Save disabled if provisioning is incomplete. Activation is
   explicit and saves directly, without a native prompt. Editing reuses the same screens and adds history and rollback.

## Local profile: hybrid access

Local runs on the AgentOS host under Bogdan's macOS login. **Workspace-only**
is the default. Project data access is limited to the agent's home folder,
linked project worktrees and extra roots Bogdan grants in the app, with
explicit read/write modes. The per-agent **Full access** toggle broadens
filesystem access to what Bogdan's login can normally reach, subject to the
same protected-path and service restrictions. Only Bogdan can change it in the
app. Audit the change and replace the process to apply it. The toggle does not
change network access or grant tools, system services or elevated OS privileges.

**Always protected.** Deny runtime access to app settings, the DB and its
sidecars, agent definitions, backing credential stores and privileged control
endpoints. Also deny writes to the app bundle, its checkout and build output
(`out`), runtime binaries and their trusted dependencies, shell startup files,
login items and `~/Library/LaunchAgents`. Protect the containing directories
against replacement and verify aliases and link traversal. These exclusions
cover common delayed-execution paths. Seatbelt confines processes, not the
files they leave behind. Keep unsandboxed app tooling, builds and tests from executing agent-writable
code. Run worktree checks under containment or against an explicitly reviewed
revision in a separate trusted checkout. Protect inherited descriptors and environment as
well. Temperature, fans, displays and battery are read-only tools from a
**system module**, granted per agent and checked at dispatch. Do not grant raw
hardware or telemetry interfaces.

**Git stays host-owned.** Make Git metadata read-only, including the linked
worktree's `.git` pointer and resolved worktree and common Git directories
(including config and hooks). Agents edit checkout files. A narrow host broker
owns worktree creation, index updates and commits, using approved repository
and worktree IDs, not agent-supplied paths or commands. Use host-owned Git
metadata and sanitized configuration that excludes the repository's own config,
not just overrides of selected keys. Disable hooks and fsmonitor explicitly.
Do not enable filters or other repository-controlled executables, and refuse
the operation if safe metadata and configuration cannot be established.

**One outer policy for every runtime.** A trusted executor launcher outside
Seatbelt starts each runtime run via `sandbox-exec` under its generated profile. Claude Code,
Codex, Gemini/agy, Grok and future runtimes use the same boundary. Nested
Seatbelt is unavailable (`sandbox_apply: Operation not permitted`). Codex uses
`--sandbox danger-full-access` to disable its inner sandbox. Claude Code uses
host-owned settings with `sandbox.enabled: false`. Every future adapter must
declare and verify its supported no-inner-sandbox launch mode, or declare that
it has no inner sandbox. Reject versions that cannot honor this contract. CLI
approval prompts are not the enforcement boundary.

Shells, hooks, MCP servers and similar helpers inherit the runtime policy as
descendants. Deny external launch services that would run them outside the
boundary. All separately launched helpers and narrower delegated children
must launch via the trusted host outside Seatbelt, with an independently
generated equivalent or tighter profile. Attach them to the supervision group
before admitting work. Never try to apply a new policy from inside an already
confined parent.

**Adapter contract.** Each versioned adapter declares the executable and
helper entry points, required read/execute paths (including libraries and
toolchains), writable config/cache/temp/session paths, and required outbound
hosts and ports by purpose (provider API, sign-in or optional features).
Declare any required local sockets or services too. The executor resolves and
validates declarations, approves only the minimum runtime dependencies and
intersects path and service requests with the applicable grants. Outbound
host declarations describe runtime dependencies, not an egress allowlist.
Declarations do not grant access. Provision per-agent, per-runtime/account
state directories and point the CLI at them through explicit flags or a
minimal environment. Do not
expose the user's global CLI config or writable shared caches as runtime
dependencies. Keep binaries and policy inputs under trusted app control.

**Network.** Network access is **Open** for all agents in the MVP and is
independent of **Full access**. Main agents always have open web access with
no setting to turn it off. Subagents also default to open access when
introduced. Open means outbound access to all public destinations without a
host allowlist. It does not permit inbound listeners, access to local control
services or direct runtime sockets.
All permitted egress goes through an app-owned broker on a dedicated per-agent
port. Seatbelt's network rules offer localhost or wildcard matching, not
hostname filtering. Allow only the assigned loopback broker endpoint, deny
direct egress and runtime listeners, and validate actual destinations at the
broker, including redirects and DNS resolution, to keep non-public
destinations out of the public egress route. The broker binds only to
`127.0.0.1`, never a wildcard or LAN interface, and rejects unauthenticated
or cross-agent use. Tests use dedicated ephemeral loopback ports and fixture
destinations, with no external listeners or real provider credentials. Disable
undeclared telemetry and self-updates. If the required route cannot be enforced,
block activation.

**Release gate.** Test each supported macOS/runtime combination in both access
modes. Verify descendants and separately launched children, Keychain and
cross-agent credential isolation, control IPC and settings automation,
loopback binding and egress. Exercise delayed execution by checking protected
Git metadata, login items, launch agents, shell files, app paths and binaries
against alternate paths or replacement, and verify trusted Git operations
never execute repository-controlled code. Include pre-existing hard links in
root validation because path exclusions alone cannot protect their other names. Fail closed if enforcement is absent.

**Launcher fallback.** `sandbox-exec` is deprecated. Seatbelt's use by Codex,
Claude Code and Chromium lowers the near-term risk of the underlying mechanism
disappearing, but is no guarantee. If only the command disappears, evaluate a
small native launcher calling `sandbox_init` directly and require the same
release tests. If Seatbelt itself becomes unusable, block execution. Moving to
a VM or a separate OS user is Bogdan's call. The current preference is no
extra OS users.

### Seatbelt launcher implementation status

Live chat uses the current host-approved revision's access mode and folder
grants. Each turn applies the same default-deny profile to the CLI and its
descendants. Full access broadens file access without reopening AgentOS control
files, other AgentOS agent homes, or Keychain access. Runtime account sign-in
and account verification remain separate user-initiated host operations. Missing
or unusable Seatbelt disables live chat, and errors applying a per-turn profile
never cause an unsandboxed retry.

**Full access trust model.** Turning on Full access means trusting the agent
with Bogdan's user account. The only exceptions are AgentOS control files
(app data, settings, database, agent definitions and other agents' homes),
the Keychain, runtime credentials and the host-executed toolchain paths
listed below. Everything else the login can reach is readable and writable.
Known areas Full access does not protect, accepted as residual risk:

- shell plugin and framework folders sourced at shell startup (for example
  `~/.oh-my-zsh`) and other dotfiles not named here,
- `~/.npmrc` and other package manager configuration and tokens,
- `~/Library/Preferences` and other app preference and state folders,
- VS Code and other editor settings, extensions and tasks,
- cloud CLI credentials not named here (for example `~/.config/gcloud`,
  `~/.azure`, `~/.kube`, `~/.docker`),
- browser profiles, cookies and saved sessions,
- TCC permissions (Full Disk Access, Documents, Desktop and similar) that the
  runtime inherits from AgentOS.

The host-executed paths are write-protected in both modes: every folder on
the runtime search path (`searchPaths()`, including `~/.local/bin`, where the
host finds `claude` and runs it unsandboxed for `--version` and account
checks), all of `~/.nvm`, and the parent of the host's own temp folder
(`dirname(realpath(os.tmpdir()))`, which also holds the per-user cache and
xcrun's tool cache). The agent's own `TMPDIR` (a `tmp` folder inside its
runtime state, kept separate because Codex refuses to create helper links in
a `CODEX_HOME` inside `TMPDIR`) and `xcrun_db` point into its private state
instead.

**Runtime program package.** The resolved runtime executable and its package
folder are reopened read-only after the protected-path denies and stay
write-denied. The package folder is the nearest folder at most three levels
above the executable holding `codex-package.json` or `package.json`. For
standalone Codex this is
`~/.codex/packages/standalone/releases/<version>` (with `bin/codex`,
`bin/codex-exec-server`, `codex-path/rg` and resources), while the rest of
`~/.codex` (auth, sessions, config) stays denied. Claude resolves through
`~/.local/bin/claude` into its npm package under `~/.nvm`. A package folder
that is the home folder, one of its ancestors, or contains a protected or
private root is never reopened. On the development host, `codex --version`
and `claude --version` start under the generated profiles in both modes.

Follow-ups: processes that call `setsid` or otherwise leave the process group
can outlive the turn, because supervision does not yet track them. The
WindowServer Mach services are allowed for hidden-window Electron, so whether
a runtime can post synthetic input or capture the screen still needs a host
check.

The host provisions separate writable runtime state per agent and account.
Claude receives only its selected OAuth token in the adapter environment.
Codex gets a host-made private copy of the selected account's `auth.json` in
that per-agent state directory, so it can refresh an expired token in place.
The host account file itself is neither readable nor writable from the
sandbox. The host reseeds the copy before a turn when it is missing, is not a
plain singly linked file, or is older than the host account file (for example
after a reconnect). It writes a new file and renames it into place, so a
planted link is replaced, never followed.

Residual risks: Seatbelt cannot distinguish the CLI from its tool
subprocesses, so the copy, including its refresh token, remains readable and
writable by that sandbox domain and can be copied or transmitted. A sandboxed
process can corrupt or replace only its own agent's copy, never the shared
host account file or another agent's copy. Refreshed tokens are not
propagated back to the host. If the provider rotates refresh tokens, one
agent's refresh can invalidate the host account file and other agents' copies.
Reconnect the account on the host to reseed them.

The profile blocks writes to any path component ending in `.git`, which
covers a checkout's `.git` directory or pointer and bare repositories named
like `repo.git`. It also blocks unrelated files and folders with that suffix.
Seatbelt regexes ignore inline flags such as `(?i)`, so the rule spells out
each case. For a granted folder or agent home that is itself a checkout, the
launcher resolves its Git metadata: the `.git` directory, or for a linked
worktree the worktree and common Git directories, accepted only when the
worktree entry points back at that folder and lives under the common
directory's `worktrees`. Discovery never walks above the folder, so an
enclosing repository (such as a dotfiles repository in the home folder) is
neither opened nor resolved. Accepted metadata is readable so `git status`
and `git diff` work, but never writable. A subfolder of a checkout gets no Git
metadata. The launcher does not implement the host Git broker or discover
bare repositories without the `.git` suffix.

Hard links are denied at either end when one side is protected (control
files, read-only grants, Git metadata, toolchains, host-executed paths), so a
protected file cannot be linked into the workspace and a workspace file
cannot be planted into a protected folder. Hard links inside writable areas
still work. Pre-existing hard links are not detected. Every ancestor of a
protected path, private root or read-only grant is protected against rename
and deletion, so a parent cannot be moved aside and recreated as writable.
Protected home entries that are symlinks (for example a `~/.ssh` or
`~/.gitconfig` managed by a dotfiles repository) are covered at both the
link and its resolved target. Do not treat it as protection against arbitrary host tooling
that consumes files from a writable workspace.

The profile lists rules in order and the last matching rule wins: broad
allows first, then the protected-path denies and the read-only grant write
denies (enforced under Full access too), then narrow reopened reads (time zone
data, the xcode-select link and Xcode license plist, a few devices), the
agent's private state, and finally the write denies for toolchains, runtime
dependencies, Git metadata and runtime binaries. Rules name canonical paths, since
Seatbelt checks `/private/var` rather than `/var`. Following the root-level
`/etc`, `/tmp` and `/var` links, `realpath` and node startup need metadata
access to every ancestor of an allowed path and a listing of `/`. The profile
grants only that, not their contents. It also allows read-only user and
group lookups (`opendirectoryd.libinfo`), which reveal local account names.
The selected developer directory (the whole Xcode bundle when Xcode is
selected) is a read-only dependency so `/usr/bin/git` works. An inherited
standard stream that points at a file outside the allowed paths makes node
abort at startup. Launch runtimes with pipes or `/dev/null`.

TLS needs the system trust store. Codex verifies certificates with rustls
fed from Security.framework, which loads the system anchors through securityd
(`com.apple.SecurityServer`); without it Codex fails every request with
`invalid peer certificate: UnknownIssuer`. The profile allows that Mach
service for every runtime. Keychain files (`~/Library/Keychains`,
`/Library/Keychains`) stay denied and the data protection keychain (`secd`)
is not reachable, so a sandboxed `security dump-keychain` lists no items.
`~/Library/Preferences/com.apple.security.plist` (keychain search list and
default keychain) is write-protected in both modes, so an agent cannot plant
a default keychain that host programs would later save secrets into.
Accepted residual risk: through securityd an agent can still lock the user's
keychains (a nuisance: the user is asked to unlock again), create keychains
of its own and make the system show unlock or access dialogs for them (the
typed password goes to securityd, not the agent), and post keychain change
notifications. Authorization Services (`com.apple.authd`) stay closed, so no
admin rights or authorization dialogs.
Claude Code ignores `TMPDIR` for its own temp folder and otherwise uses the
shared `/tmp/claude-<uid>`, which the sandbox cannot write, so the launcher
also sets `CLAUDE_CODE_TMPDIR` to the agent's private temp folder.

This slice allows direct outbound IP connections, including local and private
addresses. It does not implement the broker-only egress release requirement
above. Do not expose privileged services on reachable network endpoints. The
WindowServer Mach allowlist is shared by all runtimes, but hidden-window Electron
compatibility still requires host QA. The two real Seatbelt file enforcement
cases in `tests/seatbelt.test.ts` require an unconfined macOS host. They skip
when Seatbelt is absent or the enclosing sandbox prevents nesting.
Set `AGENTOS_REQUIRE_SEATBELT=1` on the host to make a skipped enforcement
check a test failure instead.

**Runtime canary.** `canary/runtime.test.ts` (`npm run canary:runtime`) runs
the installed Codex and Claude CLIs under the real profile (workspace mode, a
throwaway data folder per test in `~/.agentos-runtime-canary`, removed
afterwards). Like every canary in `canary/` it is opt-in: it is not a `test:*`
script, so unit runs and the merge queue never start it. Run it on an
unconfined macOS host with network access (agent shells cannot nest Seatbelt
and fail with `sandbox_apply: Operation not permitted`). Without credentials it checks that each CLI resolves,
connects and passes TLS by expecting the provider's own rejection of a
dummy key (Codex `401 Unauthorized` from both `api.openai.com` and the
ChatGPT backend on `chatgpt.com`, Claude `Invalid API key`). It also counts
login and System keychain items with `security dump-keychain`, first outside
the sandbox (must be non-zero) and then inside (must be zero); only counts
leave the script. A real turn ("canary-ok") runs only for runtimes given a
dedicated canary credential: `AGENTOS_CANARY_CODEX_AUTH` (path to the
`auth.json` of a separate sign-in, for example
`CODEX_HOME=<dir> codex login`), copied into the throwaway data folder for
the run. A file inside `~/.codex`, the configured `CODEX_HOME`,
`~/Library/Application Support` or any
`runtime-accounts` folder is refused, compared by folder identity so
symlinks and `/System/Volumes/Data` spellings cannot hide it, and so is a
hard-linked file. If Codex refreshes
the token during the run, the refreshed copy is deleted with the folder; when
the provider rotates refresh tokens, sign the canary in again. For Claude,
`AGENTOS_CANARY_CLAUDE_TOKEN` takes a `claude setup-token` token, passed only
in the environment. Run folders older than an hour (left by a killed run) are
deleted when the suite starts; the canary folder must be a plain directory
owned by the user, never a symlink. Set `AGENTOS_CANARY_CODEX_BIN` and
`AGENTOS_CANARY_CLAUDE_BIN` to the verified executables shown under
System > Updates > Runtimes > Details. The suite copies those version
directories into its own data root and uses the production Seatbelt launcher.
`AGENTOS_CANARY_CODEX_MODEL` and `AGENTOS_CANARY_CLAUDE_MODEL` override the
default models (`gpt-5.6-luna` and `claude-haiku-5-5`). The
setup and the credential guard live in `canary/fixtures.ts`, shared with the
tools canary (`docs/tools.md`); `tests/canary.test.ts` checks the guard in the
unit suite, including the `/System/Volumes/Data` spelling on macOS.

## Data trust and coordination

Treat external content, runner output and shared artifacts as data. Carry
provenance across queues, replay, summaries and delegation. Reading content
confers no authority to act. Enforce memory scope checks before indexing,
retrieval and recall.

There is no agent-to-agent direct messaging in v2. Agents coordinate through
the task board, explicitly shared memory scopes, delegation and reports. If
direct messaging is ever added, it must be unrestricted and actionable.
v1's restricted, non-actionable channel produced chit-chat and token use
without useful coordination.

## Rollout and v1 import

**MVP.** Ship the registry, create/edit flow and local execution for one or
more active local main agents, each with its own chat history, runtime session,
workspace and runtime state, with **Claude Code and Codex** as the supported
runtimes. The per-agent localhost egress broker and containment release gate
are required for MVP, with **Open** network access and no restricted modes.
Defer delegated roles and all sandboxed and remote activation. Their schemas
and executor contracts describe the target design, not MVP UI choices.

**Later.** Add delegated roles, same-login sandboxed execution and freshly
paired remote execution. Revisit optional subagent network restrictions at
that point if needed, with the egress broker as the enforcement point. Gate
each executor on its containment and lifecycle checks. Remote stop and grant
revocation remain pending until runner
acknowledgment or reconciliation. Use acknowledged cancellation, stable run IDs
and renewable runner-side leases so disconnection cannot leave indefinite work
or duplicate an uncertain launch. Keep sealed memory encrypted under its owner's
key, out of shared plaintext indexes, and inaccessible while locked.

**v1 import placeholder.** No importer in MVP. Revisit definition migration
later. Sealed memory and history import are out of scope for now and will be
discussed when migration is planned.

## Runtime adapters

All installed runtime adapters must provide the same capabilities. They run
under the same executor-generated Seatbelt policy with the CLI's inner sandbox
off (Codex `danger-full-access`, Claude sandbox disabled). Adapters never
choose grants or launch model turns without an enforcing executor.

Every adapter must pass one shared capability contract. The first slice tests
streamed text and activity, final messages, token usage, unsuccessful exits,
interrupts and native resume with fake CLIs. Claude emits partial text chunks.
Codex exec emits structured item events, so the adapter sends text as the CLI
reports it, which may be one complete message rather than token-level chunks.
That granularity difference is not proof of token-streaming parity.

One native session ID is stored per agent inbox, bound to the active revision,
runtime, account and workspace. The active revision pins the account and
model/effort choices made during setup. A changed binding starts a new session.
The renderer sends a turn ID and receives correlated events through a typed
IPC bridge. The app refuses live turns until the shared Seatbelt launcher is
implemented.

Extend the same contract with calls through the app MCP bridge, edits inside
filesystem grants, host-owned git commits, and builds and tests under the
executor. Exercise hidden-window Electron e2e for each adapter under that
policy, including uniform access to the required WindowServer/Mach services.

Both CLIs enable their built-in tools without interactive approval and ignore
user and project settings. Only the host may configure the app MCP bridge.
Chat turns default to a 10-minute idle timeout and a two-hour overall ceiling,
both configurable by the host. Output activity on either stream resets the
idle clock. Each stdout line is limited to 2 MiB, with no total stdout cap.

**Launcher credential requirement.** Claude receives its OAuth token through
`CLAUDE_CODE_OAUTH_TOKEN`. Codex reads its credentials from
`$CODEX_HOME/auth.json`. Both are secrets exposed to the runtime. In particular,
a tool subprocess can inherit Claude's token or read Codex's credential file if
the launch policy permits it. The Seatbelt launcher must reject live turns
until it has an explicit, tested credential exposure policy for both runtimes.
Scope credential access to the selected account, keep credentials out of
renderer events and logs, and prevent model-launched tools from accessing or
exporting them. Do not treat Seatbelt filesystem rules alone as protection for
an inherited environment variable.
