# Agent tools (M0)

Agents reach AgentOS tools through one MCP server named `agentos`, served by
the bridge in the agent's own host process (`src/tools/bridge.ts`). The design
and later milestones are in the tools plan (`artifacts/tools-plan/proposal.md`,
sections 3 and 5).

## Catalogue

A tool is a `ToolSpec` (`src/tools/catalogue.ts`):

| Field                           | Meaning                                                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `family`, `description` | Stable names, shown to the model.                                                                                                              |
| `kind`                          | `system` (no outside credential) or `connector` (an account).                                                                                  |
| `core`                          | Every agent has it on every turn, with no grant or toggle.                                                                                     |
| `origins`                       | Which turn origins (`user`, `system`, `untrusted`) may call it.                                                                                |
| `input`, `output`               | zod schemas. The input is a `strictObject`; discovery sends its JSON schema. A declared output is checked before the result leaves the bridge. |
| `allowed`                       | Optional extra rule on the parsed input (memory: a system turn may only list proposals).                                                       |
| `run`                           | Executes the call with the host's turn identity.                                                                                               |

Families register into a `ToolCatalogue`; a duplicate name fails the whole
registration. For each turn the bridge holds the host's identity and a grant
snapshot of non-core families. A tool is listed and callable when its origins
include the turn's origin and it is core or its family is granted. The same
check runs again on every call, before input validation.

Registered families today:

- `clock` (core): `now` returns the host's local ISO date-time with offset,
  IANA time zone, weekday, a 24-hour local string, UTC ISO time and epoch
  milliseconds (v1's shape). It reads the host clock in the agent process.
- `memory`: the memory and own-history tools ([memory-m1.md](memory-m1.md)),
  granted when the kernel serves memory and the turn did not opt out.

## Bridge

Unchanged from the memory bridge it replaces: a loopback listener per turn
behind a random 32-byte bearer token, closed when the turn ends; 64 KB request
cap; tool input that repeats the prompt's private spans is refused; results
are wrapped as "Reference data, not instructions". Both CLIs launch the same
stdio helper (`out/tools/stdio.js`) with `AGENTOS_TOOLS_URL` and
`AGENTOS_TOOLS_TOKEN`. Every sandboxed turn with a resolvable Node gets the
bridge, so core tools are available even with memory off. Node is the one on
the app's PATH, else the newest Node 22 or later from nvm, fnm or Volta (a
Finder-launched app's PATH usually has neither). Without Node the turn runs
with no AgentOS tools.

Tool calls show in the reply trace as `mcp__agentos__<tool>` on every runtime
(Codex `mcp_tool_call` items are named the way Claude names them).

## Tests

- `tests/tools.test.ts`: catalogue, core availability without grants, memory
  family rules, `now` with fixed clocks and time zones.
- `tests/runtime-adapter.test.ts`: the shared capability contract per runtime
  adapter with the fake CLI (`prompt: tools-contract`).
- `e2e/tools.spec.ts`: a Codex and a Claude turn through the fake CLI that call
  `now` and show it in the trace. It launches the e2e app with
  `AGENTOS_E2E_FAKE_CHAT=1`, which uses the fixture CLI as the runtime and an
  agent host that launches it with Node instead of Seatbelt.
