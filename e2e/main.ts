import { fixtureBinary } from "../tests/fixtures/managed-runtime/releases";
import { loadManagedRuntimes } from "../src/runtimes/managed/module";
import { codexReadings } from "../src/usage/readings";
import type { NoticeInput } from "../src/shared/notifications";
import { app, BrowserWindow, dialog, shell } from "electron";
import { mkdirSync } from "node:fs";
import { access, mkdir, readFile, rename } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { startApp } from "../src/main/app";
import { sandboxCheck } from "../src/main/runtime-checks";

const directory = process.env.AGENTOS_E2E_USER_DATA;
if (
  !process.argv.includes("--agentos-e2e") ||
  !directory ||
  !isAbsolute(directory)
)
  throw new Error("The shell fixture requires explicitly isolated test data");
mkdirSync(directory, { recursive: true, mode: 0o700 });
const workspace = join(directory, "workspace");
mkdirSync(workspace, { recursive: true, mode: 0o700 });
dialog.showOpenDialog = async () => ({
  canceled: false,
  filePaths: [workspace],
});
// Never the real Trash: "trashed" folders move into the test data.
shell.trashItem = async (path) => {
  const trash = join(directory, "trash");
  await mkdir(trash, { recursive: true });
  await rename(path, join(trash, basename(path)));
};
// Fake chat: real turns through the fixture CLI and an agent host that
// launches it with node instead of Seatbelt (see tests/fixtures).
const fakeChat = process.env.AGENTOS_E2E_FAKE_CHAT === "1";
const fixtureCli = resolve(__dirname, "../tests/fixtures/runtime-chat/cli.mjs");
app.setPath("userData", directory);
const foreground = process.env.AGENTOS_E2E_FOREGROUND === "1";
if (process.platform === "darwin" && !foreground) {
  app.setActivationPolicy("accessory");
  app.dock?.hide();
}
app.on("web-contents-created", (_event, contents) => {
  contents.setAudioMuted(true);
});
const usagePlans = new Map<string, string>();
const managedFixture =
  process.env.AGENTOS_E2E_MANAGED_RUNTIMES === "1"
    ? loadManagedRuntimes({
        entry: join(__dirname, "runtimes/managed/host.js"),
        data: directory,
        fetch: async (url) => {
          const [, , id, file] = new URL(url).pathname.split("/");
          if (id !== "claude" && id !== "codex")
            throw new Error("Invalid fixture runtime.");
          if (file === "stable") {
            const version = await readFile(
              join(directory, `fixture-${id}-release`),
              "utf8",
            ).catch((error) => {
              if (id === "claude") return "1.0.0";
              throw error;
            });
            return new Response(version);
          }
          const tamper = await readFile(join(directory, "fixture-tamper")).then(
            () => true,
            () => false,
          );
          return new Response(
            tamper
              ? Uint8Array.of(1, 2, 3, 4, 5)
              : id === "claude"
                ? fixtureBinary
                : await readFile(join(directory, "fixture-codex.tar.gz")),
          );
        },
      })
    : undefined;
(globalThis as { qaManaged?: unknown }).qaManaged = managedFixture;
startApp(
  join(__dirname, "../out"),
  (options) =>
    new BrowserWindow({
      ...options,
      show: foreground,
      focusable: foreground,
      paintWhenInitiallyHidden: true,
    }),
  () => {
    const checked = {
      status: "connected" as const,
      identity: "fixture@example.test",
      plan: "Fixture",
      models: [
        {
          id: "fixture-model",
          label: "Fixture live model",
          efforts: ["medium", "high"],
          defaultEffort: "medium",
        },
      ],
    };
    return {
      async detect(runtime) {
        if (managedFixture) return managedFixture.detect(runtime);
        if (fakeChat) return { path: fixtureCli, version: "1.2.3" };
        const path = "/fixture/" + runtime;
        if (runtime !== "codex") return { path, version: "1.2.3" };
        const version = await readFile(
          join(directory, "codex-version"),
          "utf8",
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return "1.2.3";
        });
        if (version === "error") throw new Error("Fixture detection failed");
        return { path, version };
      },
      signIn: async (profile, _bin, login) => {
        login.verifying();
        // The four-account usage fixture: the third and fourth accounts
        // added are work (SponsorUnited) seats.
        if (process.env.AGENTOS_E2E_USAGE === "four") {
          const plan =
            usagePlans.size >= 2
              ? "enterprise"
              : profile.runtime === "claude"
                ? "max"
                : "plus";
          usagePlans.set(profile.id, plan);
          return { ...checked, plan };
        }
        return profile.runtime === "claude"
          ? { ...checked, plan: "max" }
          : checked;
      },
      // Verification still succeeds when a model refresh cannot load the catalog.
      check: (profile) =>
        Promise.resolve({
          ...checked,
          models: undefined,
          ...(profile.runtime === "claude" &&
            !usagePlans.size && { plan: "max" }),
          ...(usagePlans.has(profile.id) && {
            plan: usagePlans.get(profile.id),
          }),
        }),
      chatEnvironment: (profile) =>
        Promise.resolve(
          fakeChat
            ? {
                // The host's launcher runs the CLI with Electron's Node.
                ELECTRON_RUN_AS_NODE: "1",
                AGENTOS_FIXTURE_MODEL: "fixture-model",
                AGENTOS_FIXTURE_EFFORT: "medium",
                // A compaction whose summary turn reaches for a tool.
                ...(process.env.AGENTOS_FIXTURE_COMPACT_TOOL && {
                  AGENTOS_FIXTURE_COMPACT_TOOL:
                    process.env.AGENTOS_FIXTURE_COMPACT_TOOL,
                }),
                // Where the fixture Codex logs its context use.
                ...(profile.runtime === "codex" && {
                  CODEX_HOME: join(directory, "codex-home"),
                }),
              }
            : {},
        ),
      ...(process.env.AGENTOS_E2E_USAGE === "1" && {
        readCodexUsage: async () =>
          codexReadings(
            { rateLimits: { primary: null, secondary: null } },
            Date.now(),
          ),
      }),
      // Every Codex read fails, with a message that carries a secret.
      ...(process.env.AGENTOS_E2E_USAGE === "four" && {
        readCodexUsage: () =>
          Promise.reject(new Error("401 token sk-SECRET-fixture-1234")),
      }),
      clear: () => Promise.resolve(),
    };
  },
  // The fixture runtimes can't run real turns, so e2e covers the "live chat
  // isn't enabled yet" state, whatever the host supports, unless fake chat
  // runs turns through the fixture CLI.
  {
    ...sandboxCheck,
    run: async () => {
      while (
        await access(join(directory, "fixture-check-hold")).then(
          () => true,
          () => false,
        )
      )
        await new Promise((done) => setTimeout(done, 25));
      return fakeChat
        ? { state: "pass", detail: "Fixture launcher." }
        : {
            state: "warning",
            detail: "Seatbelt is unavailable. Live chat is disabled.",
          };
    },
  },
  fakeChat ? join(__dirname, "agent/host.js") : undefined,
  (post) => {
    (
      globalThis as typeof globalThis & {
        postFixtureNotice?: (notice: NoticeInput) => Promise<void>;
      }
    ).postFixtureNotice = post;
  },
  managedFixture,
);
