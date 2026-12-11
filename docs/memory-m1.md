# Memory M1 backend

The app starts a dedicated SQLite worker on demand. It keeps private stores
under `userData/memory/<agent-id>.sqlite` and explicitly granted stores under
`userData/memory/shared-<scope>.sqlite`. The app chooses both files and
provenance from the active definition and turn, never from MCP claims.
Every main agent reads and writes the common shared scope `everyone`, unless
its definition grants that scope differently; other shared scopes need an
explicit grant. Only user turns (and the operator) write to a shared scope:
scheduled and report turns keep to the private store. A shared memory holds
in every project, so a save from a project chat needs `global`, and a
project-limited memory is made global before it moves to a shared scope. In a
shared store an agent retires only the entries it wrote; the operator may
change any. Recalled shared entries say who wrote them (`by`: user, you or
another agent). Any text change clears an entry's shareable approval.

**Approval.** Every main agent reads `everyone`, but an agent's write to a
shared store waits for the user (the operator's own writes from the Memory
page do not). `memory_save` to a shared scope and `memory_move` (or a copy)
into one write the entry with status `pending` and a `review` record (request
`save`, `move` or `copy`, the private source and its revision, or the entry it
`supersedes`). A pending entry is hidden from every other agent (search, get,
recall, links and duplicate hints) and never recalled; the asking agent can
read it, edit it (each edit bumps the revision) or retire it (withdrawn). The
tool result says `pending: true`. The user decides with the `review` memory
request (`agentId` of the asking agent, `id`, the `rev` they saw, `approve` or
`reject`); a revision that changed since then is refused as
`stale_revision`, so an edited entry needs a fresh decision. Approve makes it
active, retires the entry it supersedes, and for a move retires the private
original with a pointer (unless the original changed after the request: it
then stays, and the card says so). Reject soft-deletes the shared entry; the
original is untouched. Approving again, or the agent's next recall, finishes
a move whose original was not retired yet. A replacement is approved only
while the entry it supersedes is still active at the revision the agent saw
(`stale_replacement` otherwise), so two corrections never both go live. A
withdrawn or rejected request stays hidden from other agents. Moving a memory
whose exact revision the user already approved as a copy only retires the
original, with no new request. Only the user pins or weights a shared entry (`user_only`
for an agent's patch to its request), and the approval card shows the tags, so
nothing the user did not see goes live. An agent
cannot edit a shared entry other agents already read
(`approval_required`): it saves a replacement with `supersedes`, which may
name any active entry of that store, for the user to approve. On the agent's
next turn with recall, `<agentos_memories>` carries `share_decisions` for
decisions of the last 14 days it was not yet told (recorded as `reviews` in
the turn's recall log), so each outcome is told once.

The tool descriptions and the tool-use preamble ask agents to choose the scope
on every save: shared for facts about the user, their preferences, how
AgentOS works and conventions every agent needs; private for their own project
work; and to propose shared when something general is in doubt.

`memory_move` changes where a memory lives. An agent moves only its own
private memories: to a shared scope it may write (a new entry in that store;
the original is retired as obsolete with a pointer to it, or kept with `copy`),
or between the chat's project and every project (`to: "private"` with
`global`; the same entry gets a new revision). Moves to a shared store count
against the save quota and refuse an identical active entry there. The
operator may also move a shared entry into a private store; the retired
shared original stays readable, as obsolete, to agents with access to its
scope. A retry after an interrupted move finishes from the copy already
written (its provenance names the original), and an identical entry blocks a
move only where it is visible. A moved entry
starts unshareable and without links, and its provenance names the original.

Only the operator can mark a shared entry
shareable for untrusted reads. Editing the content clears that approval. Revision snapshots are immutable. Retirement
and soft deletion keep the revision trail. Removing an agent removes its
private store and snapshots but does not touch shared stores.

The worker uses FTS5 with porter stemming and can fuse lexical ranks with
cosine ranks for a single embedding model. It falls back to FTS5 when the
embedder is unavailable. Recall uses a 400 ms wall-clock budget, at most five
items and approximately 700 tokens for the items, plus an operator profile of
up to approximately 500 tokens. The conservative byte-based token estimate is
not the runtime tokenizer. Entries already injected at the same revision in
the current native session are skipped. The recall log records candidates,
scores, injected revisions, prompt text, estimated tokens and latency. A recall
that misses the deadline is logged as skipped and never counts toward dedupe.
The backend accepts a per-turn `noMemory` flag. Opted-out turns use a separate
native session binding and are excluded from memory history tools. The renderer views are described in
[memory-ui.md](memory-ui.md).

### Tasks in recall

Each agent's task board is indexed in its own private store (`memory_tasks`,
FTS5 and vectors), never in a shared one. The tasks stay in the Tasks store:
after every board write (create, update, comment, project archive or
restore), and for every agent after the tasks module archived due tasks
and once storage is first healthy after a start, the kernel relays pages of
changed tasks (`task.feed` from the storage worker) to the memory writer, which redacts
and indexes them without waiting for the embedder; recall embeds missing
entries within its budget. The feed follows a per-task change number kept
by triggers (`task_items.change_seq`), not the clock. An entry holds the
title, status, description, Won't Do reasons and the newest comments. Recall
adds at most two tasks, in the `tasks` field of `<agentos_memories>`, within
the same 700-token budget, chosen before memories so a rejected idea's
reason is not crowded out; a long entry is shortened (latest comment, then
description) before it is dropped. Only
the chat's project is searched, and nothing while that project is archived;
archived tasks stay searchable. Turns without a project, delegated and
untrusted turns get no tasks. The recall log lists injected tasks under
`tasks` (task ID and index hash), and a task is not injected twice in a
session unless it changed.

## Runtime bridge and permissions

The memory tools are the `memory` family of the generic `agentos` tool bridge
([tools.md](tools.md)). Only a prepared local turn receives the MCP
configuration. Claude takes a strict inline `--mcp-config`. Codex takes a
per-invocation `mcp_servers.agentos` override. Both launch the same bundled native stdio
helper (`out/tools/agentos-mcp`, no Node needed). The helper forwards MCP requests to a listener on
`127.0.0.1` using a random, per-turn bearer capability supplied in the
environment. The listener runs in the agent's own host process, not in the
Electron main process. It captures the host's immutable turn identity, rejects
other callers, and closes when the turn ends. Its tool calls reach the memory
engine and chat history through the kernel's agent services, bound to the
agent. The capability is scoped to the
turn, not to the individual helper process inside that turn's sandbox.

The helper links only libSystem. It needs read access to its own binary and
the existing loopback outbound IP allowance. Seatbelt reopens only that exact
file for read and denies writes. Nothing reopens the memory or chat database directories. The listener
needs no public interface and the helper needs no inbound network allowance.
QA should test both CLI configurations and a canary read/write under actual
Seatbelt, in Workspace and Full modes, including denial of direct database
reads and other agents' memory. The fake-CLI contract covers stdio discovery
and calls and host authentication, but not CLI-specific MCP implementation or
Seatbelt enforcement. Verify that native CLI memory stays disabled on both
runtimes.

Current chat entry points accept user turns only. Untrusted and system policy
is enforced at tool discovery and dispatch for future entry points. History
uses the existing owner-bound chat storage. It returns redacted snippets or a
size-capped source, and searches private incident and episode memories. The
local v2 chat store has no run/report transcript source, so those lookups
return no result until that source exists. Chat search scans the existing
owner transcript on demand inside the storage worker, newest first, and
returns only redacted hits, without building a second transcript store.

The authorized shell IPC exposes browse/search, get, save, update, retire,
revisions, profile, shareability, and per-turn recall log. The proposals tool
is present with an empty inbox. Candidate creation, acceptance, automatic
explicit-save detection, nightly maintenance and import are later milestones.

## Embedding and evaluation

The embedder runs in an isolated host child with four inference threads and
exits after two idle minutes. It creates only an embedding context, with a
256-token context and batch. Retained native memory grows by about 1.1 MB per
token of the longest input seen, so the context caps that growth. Longer
memories are truncated for the vector and remain fully searchable through
FTS5. The child runs a minor V8 collection after each input. Each evaluation
leaves native buffers behind JS wrappers that V8 does not count as heap
pressure, so without that collection warm RSS climbs by 250 to 450 MB.
Model weights are memory-mapped without locking pages. GPU selection is
automatic by default. Set `AGENTOS_EMBED_CPU=1` for the app or pass `--cpu`
to the harness to disable Metal and offload. CPU mode requires a CPU-capable
prebuilt binding. No model or binary is downloaded at inference time. The
default model discovery checks the existing cached EmbeddingGemma-300M Q8_0
file. Set `AGENTOS_EMBED_MODEL` to an alternate local path to the same model if
needed. The host needs a compatible prebuilt `node-llama-cpp` installation
resolvable from the app, or `AGENTOS_LLAMA_MODULE` pointing to its absolute
JavaScript entry. The app does not bundle this optional native dependency.
The engine caches vectors lazily by memory revision and engine version.
Queries use EmbeddingGemma's retrieval prompt (`task: search result | query:`)
and memories its document prompt (`title: … | text: …`).

The helper guard uses process RSS because it is available without a platform
tool. RSS includes resident mapped pages and is not macOS physical footprint.
About 330 MB of it is the clean, mapped model file. Host measurements on an M1
Max with Metal: 620 to 690 MB after warmup, 683 MB after the gold set, and
886 MB after max-length 254-token inputs (physical footprint about 220 MB and
440 MB). The 1,100,000,000-byte guard leaves over 200 MB above that worst case.
Exceeding it, a child failure, or a request timeout stops the helper, logs the
reason, and pauses embeddings for one minute before retrying on demand. The
guard is checked after
inference responses, not a hard peak-memory cap. Disabling Metal offload with
`gpuLayers: 0` costs about 300 MB more because the weights are repacked into
anonymous memory, and it is not faster.

Lexical candidates come from an FTS5 OR query over content words. A standard
English function-word list is dropped first. Search fuses the lexical rank and
the cosine rank (cosines of at least 0.5 only) with equal-weight reciprocal
rank fusion. Recall injects a candidate only on independent evidence. It must
match at least two distinct query terms (or the only one), or have a cosine of
at least 0.5 alongside a lexical match, or a cosine of at least 0.6 on its own.
Without a vector, as in FTS-only mode or after a semantic timeout, only the
lexical rule applies. EmbeddingGemma cosines between unrelated short texts sit
around 0.25 to 0.45. On the gold set, no-match turns peak at 0.46, wrong
memories at 0.55 and paraphrased right ones mostly at 0.62 to 0.76. The
thresholds are round values with margin above that noise band, not fitted to
individual queries. Turns of up to eight words are treated as follow-ups and
expanded with the last sentence of the previous answer. Manual search
includes semantic-only candidates with a cosine of at least 0.5. If a cold
start, index fill or warm query uses up the semantic budget, recall still
injects its FTS results under the lexical rule and records the timeout. The
harness warms the model and index outside the timed queries.

Run from the worktree using the same fixture for each run. Omit the CPU run
if the installed binding has no CPU binary.

```sh
npm run build
npm run eval:memory -- --fts
export AGENTOS_LLAMA_MODULE=/absolute/path/to/node-llama-cpp/dist/index.js
OMP_NUM_THREADS=4 nice -n 10 npm run eval:memory -- --require-hybrid
OMP_NUM_THREADS=4 nice -n 10 npm run eval:memory -- --cpu --require-hybrid
```

`--require-hybrid` fails if the model cannot warm up. Compare Recall@5,
irrelevant injections as a share of all injections, unexpected injections on
zero-expected turns, estimated tokens per turn, warm p95 latency, semantic
timeouts, eval-process RSS and embedder RSS after warmup and at the end of the
run. Per-query diagnostics include category, timeout, latency and cosine
scores for retrieved candidates.

The default fixture is [memory-gold.json](../eval/memory-gold.json). Add atomic,
sanitized memories under short stable labels and real user queries under
`queries`. Label each query with the memories that would have helped, or an
empty list if none would. Include short follow-ups (with an optional `prior` assistant sentence),
zero-expected turns, paraphrases, Romanian queries and tempting irrelevant near-matches. Keep
private or work-sensitive corpora out of git and pass their file path as an
argument. The harness creates and removes a disposable store. Aim for roughly
100 labelled queries before treating the thresholds as release evidence.
