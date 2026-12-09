# AgentOS v2

AgentOS v2 is a modular Electron control plane. This first skeleton includes
two independent echo agents and a window for module health, agent and subagent
processes, queue depth, and manual stop controls. It has no durable user data or
real CLI adapters. See [the architecture](docs/architecture.md).

## Run locally

Use macOS or Linux and Node 24 LTS (Node 22.12+ also builds the skeleton).
Electron supplies its embedded Node runtime to the agent hosts.

```sh
npm ci
npm run build
npm start
```

Set `AGENTOS_DEMO=idle` to queue three harmless jobs on Alpha at startup.
Use `AGENTOS_DEMO=cpu` for jobs that exercise worker threads. Stop a subagent
to let the next queued run start, or stop Alpha to terminate its process group
and discard its queue. No demo runs by default.

## Checks

```sh
npm run typecheck
npm run lint
npm run format:check
npm test
```

Tests build the subprocess entries before Vitest runs. Integration tests need
permission to launch and signal Node children on a POSIX host. Unit tests
can be run separately with `npx vitest run tests/core.test.ts`.
