# AgentOS v2

AgentOS v2 is a modular Electron control plane. The desktop shell checks local
readiness, sets up a local chat agent, and stores its configuration and active
revision in the SQLite-backed registry. Activation requires native macOS
confirmation. Chat, runtime accounts, and agent execution are not available
yet. See [the architecture](docs/architecture.md).

## Run locally

Use macOS or Linux and Node 24 LTS (Node 22.13+ also runs the SQLite tests).
Electron supplies its embedded Node runtime to the agent hosts. On macOS, install
the Xcode Command Line Tools to build the small process-listing helper.

```sh
npm ci
npm run build
npm start
```

## Local storage

The app creates `agentos.db` in Electron’s userData directory, typically
`~/Library/Application Support/agentos-v2/` on macOS. A dedicated worker runs
the integrity check and takes a consistent snapshot in `storage-backups/`
before applying pending migrations and keeps the five newest migration snapshots.
Keep the database and its WAL sidecars
together. Use a storage snapshot rather than copying the live database file.
Startup failures appear in the startup checklist and disable writes. Registry
definitions can store Keychain reference IDs, never credential values.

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

On a desktop host, run the shell flow with `npm run test:e2e`. The test uses a
separate main entry and temporary app data. Native confirmation is stubbed only
in that entry and cannot be switched off in the normal app. The test captures
screens using Electron; set `AGENTOS_SCREENSHOT_DIR` to also keep copies in a
specific directory.
