# AgentOS v2

AgentOS v2 is a modular Electron control plane. This first skeleton includes
two independent echo agents and a read-only window for module health, process
IDs, queue depth, and sampled resource usage. It has no durable user data or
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
Use `AGENTOS_DEMO=memory` to demonstrate the group RSS limit, or
`AGENTOS_DEMO=cpu` for one bounded CPU demo. Beta stays up and Alpha's last
failure remains visible after a successful restart. No demo runs by default.

## Checks

```sh
npm run typecheck
npm run lint
npm run format:check
npm test
```

Tests build the subprocess entries before Vitest runs. Integration tests need
permission to launch Node children and run `/bin/ps` on a POSIX host. Unit tests
can be run separately with `npx vitest run tests/core.test.ts`.
