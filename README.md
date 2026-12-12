# AgentOS v2

AgentOS v2 is a modular Electron control plane. The desktop shell checks local
readiness, sets up a local chat agent, and stores its configuration and active
revision in the SQLite-backed registry. Chat, runtime accounts, and agent execution are not available
yet. See [the architecture](docs/architecture.md).

## Run locally

Use macOS or Linux and Node 24 LTS (Node 22.13+ also runs the SQLite tests).
Electron supplies its embedded Node runtime to the agent hosts. The build
compiles small native helpers: on macOS, install the Xcode Command Line Tools;
on Linux, install a C compiler available as `cc` (for example `build-essential`
or `gcc`). Each build replaces the helpers and the renderer's page, stylesheet
and fonts file by file atomically, so two builds in the same checkout can run at
once and never expose a missing or half-written file.

```sh
npm ci
npm run build
npm start
```

Electron is pinned to 44.12.2 to avoid a macOS regression that leaves the window
position stale after dragging it across displays
([electron/electron#55518](https://github.com/electron/electron/issues/55518)).
Upgrade once an Electron release includes
[Chromium change 8885234](https://chromium-review.googlesource.com/c/chromium/src/+/8885234).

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
npm run test:affected
```

Tests build the subprocess entries before Vitest runs. Integration tests need
permission to launch and signal Node children on a POSIX host. Unit tests
can be run separately with `npx vitest run tests/core.test.ts`.

For day-to-day changes, use `npm run test:affected` and, on a desktop host,
`npm run test:e2e:affected`. Both compare the working tree (including untracked
files) to the merge base with local `main`. Override the ref with
`npm run test:affected -- --base origin/main` (same option for e2e). Pass
`--dry-run` after `--` to print the selection without building or running tests.
The commands
print the affected `src/<module>/` directories and follow imports and manifest
dependencies to include consumers. Vitest's `related` search starts from
changed source files and test files selected by module imports or built-entry
references. Tag each Playwright spec's tests with `@<module>`
for every module the flow covers. Core, shared contracts and build config changes
run both full suites. Docs-only changes run neither suite, but still run the
typecheck, lint and format checks separately. Use `npm test` and
`npm run test:e2e` for full runs before a release.

QA agents must use the background e2e scripts. They create hidden, non-focusable
windows and hide the Dock icon on macOS. Electron mutes all test web contents
while the renderer still runs its audio code. The test uses a
separate main entry and temporary app data. The test captures
screens using Electron; set `AGENTOS_SCREENSHOT_DIR` to also keep copies in a
specific directory.

Managed-runtime QA can opt into foreground Electron with
`AGENTOS_E2E_FOREGROUND=1`. The managed fixture uses the production supervisor,
updater server, network bridge, install/receipt logic and startup detection;
release bytes and platform signature/probe dependencies are deterministic test
fixtures. No real credentials or vendor network requests are used. The deadline
regression holds a startup check open while the child publishes after the
1.5-second detection cap, then requires the checklist to refresh automatically.
Run the foreground regression and affected update flows with:

```sh
env AGENTOS_E2E_FOREGROUND=1 OMP_NUM_THREADS=4 UV_THREADPOOL_SIZE=4 nice -n 10 npm run test:e2e -- e2e/runtime-updates-process.spec.ts e2e/runtime-updates.spec.ts e2e/runtime-updates-states.spec.ts e2e/runtime-updates-tamper.spec.ts --repeat-each=3
```

This verifies the supervised path, not real macOS proxy routing or enterprise
certificate trust; those require a configured host-network check.

### Circadian theme

The colours follow the local time (Aurora, Zenith, Horizon, Eclipse; see
`src/renderer/theme/`). `npm run check:contrast` checks WCAG AA for the four
palettes, sampled transition points and text over the wave band.

Settings > Appearance chooses the theme: Circadian (the default, following
the local time) or one of the four palettes locked, and turns the ambient
wave on or off. The choice is saved in localStorage (`agentos.circadian`),
applied before the first paint by `theme-boot.js` and survives restarts.
Values saved by the former dev control load as the new shape ("auto" becomes
Circadian; its time-of-day override is dropped).

### Chat message chime

A soft chime plays when a new agent reply adds to a chat's unread count in the
sidebar. Replies in the open, focused chat are silent. A burst of unread
replies plays one chime and resets after ten seconds without another unread reply.

### Emoji in chat

Type a Slack-style shortcode such as `:tada:` or start with two characters
after the colon to see suggestions. Use the arrow keys to browse, Tab or Enter
to insert, and Escape to close. Common emoticons like `:) ` convert as you type
the space. Cmd/Ctrl+Z restores the literal text immediately after conversion.
Code and URL text stay literal. Emoji render as native Unicode using a locally
bundled [iamcal emoji-datasource 16.0.0](https://github.com/iamcal/emoji-data)
shortcode table. Workspace custom emoji aren't included.

### Notifications

The sidebar bell opens a chronological inbox for reminders and system notices.
Opening an item marks it read once its source is located. Bulk marking covers
the items present when confirmation opened. Chat replies and pending shared
memory approvals use a separate sidebar marker, and viewing a chat only clears
its unread replies. Opening a reminder preserves existing unread replies in
that chat. Replies that arrive while the chat is visible and focused are marked
read. Deleting an agent also removes its reminders and delivery notices.

Settings → Notifications controls the Wood tap sound and offers a preview.
Notification delivery stays inside AgentOS.
The update notice hook accepts a version from a future updater. The Electron
fixture can publish version notices through the same hook.

### Sounds

Settings → Sounds has independent sound choices and on/off switches for system
notifications and new chat messages. Both pickers offer the same synthesized
sounds. Play previews the selected sound even when its switch is off. The
default choices are Wood Tap and Message Chime. An existing notification mute
carries over to the notification sound switch.
