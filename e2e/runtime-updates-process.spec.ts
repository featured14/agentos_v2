import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Shell } from "../src/shared/shell";

test(
  "supervised updater publishes after the startup deadline and refreshes in-flight checks",
  {
    tag: ["@runtimes", "@main", "@renderer"],
  },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-managed-startup-"));
    const launch = () =>
      electron.launch({
        args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
        env: {
          ...process.env,
          AGENTOS_E2E_USER_DATA: directory,
          AGENTOS_E2E_MANAGED_RUNTIMES: "1",
        },
      });
    let app: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      await writeFile(join(directory, "fixture-codex-release"), "1.0.0");
      app = await launch();
      let page = await app.firstWindow();
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const { shell } = window as unknown as { shell: Shell };
            const installs = await shell.runtimeInstalls();
            return [
              installs?.claude.current?.version,
              installs?.codex.current?.version,
            ];
          }),
        )
        .toEqual(["1.0.0", "1.0.0"]);
      // Let both background checks finish before restarting against their receipts.
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const rows = await (
              window as unknown as { shell: Shell }
            ).shell.runtimeInstalls();
            return [rows?.claude.checking, rows?.codex.checking];
          }),
        )
        .toEqual([false, false]);
      await app.close();
      app = undefined;
      await writeFile(join(directory, "fixture-hold"), "1");
      await writeFile(join(directory, "fixture-check-hold"), "1");
      app = await launch();
      page = await app.firstWindow();
      const checks = () =>
        page.evaluate(
          async () =>
            (await (window as unknown as { shell: Shell }).shell.checks())
              .checks,
        );
      await expect
        .poll(
          async () =>
            (await checks()).find((row) => row.id === "claude")?.state,
        )
        .toBe("warning");
      expect((await checks()).find((row) => row.id === "sandbox")?.state).toBe(
        "pending",
      );
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.isVisible(),
        ),
      ).toBe(process.env.AGENTOS_E2E_FOREGROUND === "1");
      const childPid = await app.evaluate(() =>
        (
          globalThis as unknown as { qaManaged: { pid(): number } }
        ).qaManaged.pid(),
      );
      expect(childPid).toBeGreaterThan(0);
      expect(childPid).not.toBe(app.process().pid);

      await rm(join(directory, "fixture-hold"));
      await expect
        .poll(() =>
          page.evaluate(
            async () =>
              (await (window as unknown as { shell: Shell }).shell.runtimes())
                .detection.claude?.version,
          ),
        )
        .toBe("1.0.0");
      // Publication happened, while the initial checklist still cannot finish.
      expect((await checks()).find((row) => row.id === "sandbox")?.state).toBe(
        "pending",
      );
      await rm(join(directory, "fixture-check-hold"));
      await expect
        .poll(async () =>
          (await checks())
            .filter((row) => row.id === "claude" || row.id === "codex")
            .map((row) => row.state),
        )
        .toEqual(["pass", "pass"]);
    } finally {
      // Release fixture gates even when an assertion fails, allowing orderly exit.
      await rm(join(directory, "fixture-hold"), { force: true });
      await rm(join(directory, "fixture-check-hold"), { force: true });
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
