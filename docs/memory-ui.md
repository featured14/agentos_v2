# Memory UI

The renderer shows memory in three places. It reads and writes only through
typed shell IPC and never opens a memory database.

- **Memory** in the sidebar: Memories (search, agent, scope, kind and status
  filters, a list and detail with provenance, connections, revisions and recall
  usage, plus edit, pin, move and mark obsolete), Inbox, Recall log and
  Health. Move sends a private entry to every project or to a shared scope its
  agent writes, or a shared entry to a writer's private store; the original
  stays in history as obsolete, with a pointer to the moved entry.
  The Inbox lists share requests waiting for approval (its tab shows the
  count), each with Approve and Reject, then proposals from
  `memory_proposals`, which stays empty until distillation lands. Pending
  entries also appear in Memories under the "Waiting for approval" status.
- The chat: when an agent asks to share a memory (a shared save, move or
  copy), an approval card follows that reply, with the memory's text, why,
  tags and what it would replace (and whose that is), the asking agent and
  Approve and Reject. The card keeps its outcome (approved,
  rejected or withdrawn) across restarts; the text shows as plain text.
- The agent page: **Projects**, **Tasks**, **Memory** and **Overview** tabs
  under the agent's name, with no breadcrumbs. The Memory tab shows the agent's
  private store and the shared scopes it was granted. A scope is read-only
  unless the grant allows writes. The tab also has the profile block and the
  agent's recall log. Beside every tab (and the Archived projects view), the
  chat stays in the full-height, resizable right-hand column, also in a small
  window.
- The chat bar above the transcript switches project (its newest chat opens)
  and chat within the project, renames the chat, and starts a new chat. A new
  chat is titled after its first message: the first line at once, then 2 to 4
  words from the small Claude model of a Claude account on a verified
  personal plan (Free, Pro or Max; never Team, Enterprise or unknown), unless
  the user renamed it meanwhile. Titles use only
  the message's safe part: private text and secrets redacted, and nothing
  from where a credential may start (a secret-like key with `:` or `=`, an
  auth scheme). A message with private text keeps that shortened title and
  is never sent. A new
  chat left without a message is removed when the user moves to another chat
  or leaves the agent (never a chat with a message, a running turn, or the
  agent's only chat).
- Unread cues: a reply saved in a chat the user is not looking at counts as
  unread on that chat (and on its collapsed project folder) and puts a green
  dot on the agent in the sidebar. Viewing the chat clears it. The read mark
  is stored per chat (`runtime_chats.read_at`), so it survives a restart.
- Chat replies: a collapsed **Trace** before the reply. While the reply runs it
  shows a live seconds counter, then the total duration. Its Recall step
  (collapsed until opened) lists the injected memories with their scores
  (cosine when the embedder answered, else matched terms) and the reason. Tool
  activities follow as their own entries. The trace opens the full recall
  log, and the recall log's **View reply** returns to the reply with its trace
  open.

## IPC

`shell:memory-view` takes one validated request:

| kind        | input                                 | returns                                            |
| ----------- | ------------------------------------- | -------------------------------------------------- |
| `library`   | optional `agentId`                    | agents, shaped records, the agent's profile        |
| `recalls`   | optional `agentId`, optional `turnId` | per-turn recall entries, newest first              |
| `health`    | none                                  | counts, recall latency and timeouts, engine status |
| `revisions` | `agentId`, memory `id`                | the revision trail                                 |

The kernel resolves the agents in view and their turn times (a keyed read,
not the full transcript); a read-only memory worker gathers and shapes the
view next to the store (`src/memory/view.ts`), on its own connections, so a
heavy view never queues in front of a turn's recall in the writer. Until the
writer has created and migrated a store, its views are read by the writer. Without an `agentId`, a request covers every enabled main agent. With one, it
covers that agent's private store and granted scopes only. Records name other
agents only in the global view. Shared entries appear once, edited through an
agent that has write access to the scope. Writes reuse `shell:memory`
(`memory_save`, `memory_update`, `memory_forget`, `memory_move` and
`profile`) as the operator.

`shell:memory-activity` pushes one event when an engine operation starts and
one when it ends (`recall`, `save`, `update`, `forget`, `move`). Each event has the
agent, outcome, latency and injected count. The activity strip animates only
between those two events. It shows the outcome for 2.5 seconds, then returns
to "Memory is quiet". The views reload after each finished operation.

For these views the engine adds three read-only worker operations: `list`
(an operator's visible entries, without soft-deleted ones), `logs` (the newest
recall log rows, capped at 500 per agent) and `engine` (the embedder id and its
last reported RSS). The memory service reports activity for recall and the
four write tools.

## Graph

The Graph view loads `out/renderer/graph.js` on first use, as a script element
from the app's own origin. That bundle holds PixiJS (WebGL, with the
`pixi.js/unsafe-eval` shader path, so the CSP needs no `unsafe-eval`). The
force layout (`src/renderer/memory/graph-layout.ts`) groups nodes by agent or
scope. It bounds repulsion work with a grid and a per-node neighbour cap.
A tick at 1,500 nodes and 3,000 links takes a few milliseconds
(`tests/memory-graph.test.ts`). The scene culls off-screen nodes and edges. At
overview zoom it samples the edges. It draws labels only on hover, on the
selection and at close zoom (at most 24), and group labels without a legend.
It paints only while the layout moves, during a drag or pan, or after a camera
change. The canvas `data-frames` attribute counts painted frames for tests.
With Reduce Motion, the layout settles before the first paint and drags move
only the dragged node. If WebGL fails or the context is lost, the view offers
the list. The selector under the graph pages through every result, so each
node is reachable from the keyboard. Arrow keys pan the focused canvas, and
plus, minus and 0 zoom and fit.
