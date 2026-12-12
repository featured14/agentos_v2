import { _electron as electron, expect, test } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const shots = process.env.QA_SHOTS;

test(
  "setup shows progress states and a tampered download is rejected with a clear error",
  { tag: ["@renderer"] },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-runtime-tamper-"));
    if (shots) await mkdir(shots, { recursive: true });
    const shot = async (page: import("@playwright/test").Page, n: string) => {
      if (shots) await page.screenshot({ path: join(shots, `${n}.png`) });
    };
    try {
      await writeFile(join(directory, "fixture-tamper"), "1");
      await writeFile(join(directory, "fixture-codex-release"), "1.0.0");
      const app = await electron.launch({
        args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
        env: {
          ...process.env,
          AGENTOS_E2E_USER_DATA: directory,
          AGENTOS_E2E_MANAGED_RUNTIMES: "1",
        },
      });
      try {
        const page = await app.firstWindow();
        await expect(
          page.getByRole("heading", { name: "Set up runtimes" }),
        ).toBeVisible();
        await shot(page, "01-first-run-setup");
        // Tampered bytes never become an installed runtime.
        await expect(page.getByText(/installed 1\.0\.0/i)).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Retry" }).first(),
        ).toBeVisible();
        const body = (await page.locator("body").innerText()).toLowerCase();
        expect(body).toMatch(/verif|checksum|digest|match|tamper|corrupt/);
        await shot(page, "02-tampered-rejected");
        await rm(join(directory, "fixture-tamper"));
        await page
          .getByRole("button", { name: "Retry" })
          .first()
          .click();
        await expect(page.getByText(/1\.0\.0/).first()).toBeVisible();
        await shot(page, "03-retry-succeeds");
      } finally {
        await app.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
