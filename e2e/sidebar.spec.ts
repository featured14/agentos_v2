import {
  _electron as electron,
  expect,
  test as base,
  type Locator,
  type Page,
} from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const test = base.extend<{ sidebarPage: Page }>({
  sidebarPage: async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-sidebar-"));
    try {
      const app = await electron.launch({
        args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
        env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
      });
      try {
        const page = await app.firstWindow();
        await expect(
          page.getByRole("heading", { name: "No agents yet" }),
        ).toBeVisible();
        await use(page);
      } finally {
        await app.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
});

async function expectArrowRotation(
  arrow: Locator,
  direction: "left" | "right",
) {
  await expect(arrow).toHaveAttribute("data-direction", direction);
  const cosine = direction === "left" ? 1 : -1;
  await expect
    .poll(() =>
      arrow.evaluate((element, expected) => {
        const { a, b, c, d } = new DOMMatrixReadOnly(
          getComputedStyle(element).transform,
        );
        return Math.max(
          Math.abs(a - expected),
          Math.abs(b),
          Math.abs(c),
          Math.abs(d - expected),
        );
      }, cosine),
    )
    .toBeLessThan(0.001);
}

const coverage = { tag: ["@renderer"] };

test(
  "logo hover opens an overlay with a stationary toggle that pins it",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = page.getByRole("complementary", {
      name: "AgentOS sidebar",
    });
    const dock = page.locator(".nav-dock");
    const main = page.getByRole("main");
    const collapse = page.getByRole("button", { name: "Collapse sidebar" });
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    const logo = page.getByRole("img", { name: "AgentOS", exact: true });
    const arrow = sidebar.locator(".sidebar-toggle-arrow");
    const pinnedToggle = await collapse.boundingBox();
    const pinnedLogo = await logo.boundingBox();
    expect(pinnedToggle!.x + pinnedToggle!.width).toBeLessThanOrEqual(
      pinnedLogo!.x,
    );
    await expectArrowRotation(arrow, "left");
    await collapse.click();
    await expect(sidebar).toHaveCSS("width", "58px");
    const toggle = await expand.boundingBox();
    expect(toggle?.x).toBe(pinnedToggle?.x);
    await expectArrowRotation(arrow, "right");
    await expand.hover({ position: { x: 4, y: 4 } });
    await expect(sidebar).toHaveAttribute("data-expanded", "false");
    const content = await main.boundingBox();
    await logo.hover();
    await expect(sidebar).toHaveCSS("width", "228px");
    await expect(dock).toHaveAttribute("data-pinned", "false");
    expect(await main.boundingBox()).toEqual(content);
    expect(await expand.boundingBox()).toEqual(toggle);
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(arrow).toHaveAttribute("data-direction", "right");
    await expand.click();
    await expect(dock).toHaveAttribute("data-pinned", "true");
    await expect(dock).toHaveCSS("width", "228px");
    await expect(sidebar).toHaveCSS("width", "228px");
    await expectArrowRotation(arrow, "left");
    expect((await collapse.boundingBox())?.x).toBe(pinnedToggle?.x);

    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", "58px");
    await expand.click();
    await expect(dock).toHaveAttribute("data-pinned", "true");
  },
);

test(
  "moving from nav items to the logo keeps the overlay open",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = page.getByRole("complementary", {
      name: "AgentOS sidebar",
    });
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", "58px");
    await page.getByRole("button", { name: "Agents", exact: true }).hover();
    await expect(sidebar).toHaveCSS("width", "228px");
    const transitions = await sidebar.evaluateHandle((element) => {
      const records: string[] = [];
      new MutationObserver((changes) => {
        for (const change of changes) records.push(change.oldValue ?? "");
      }).observe(element, {
        attributes: true,
        attributeFilter: ["data-expanded"],
        attributeOldValue: true,
      });
      return records;
    });
    await page.getByRole("img", { name: "AgentOS", exact: true }).hover();
    await expect(sidebar).toHaveAttribute("data-expanded", "true");
    await page.getByRole("heading", { name: "No agents yet" }).hover();
    await expect(sidebar).toHaveCSS("width", "58px");
    expect(await transitions.jsonValue()).toEqual(["true"]);
    await transitions.dispose();
  },
);

test(
  "the sidebar toggle is keyboard accessible",
  coverage,
  async ({ sidebarPage: page }) => {
    const collapse = page.getByRole("button", { name: "Collapse sidebar" });
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    await page.keyboard.press("Tab");
    await expect(collapse).toBeFocused();
    await page.keyboard.press("Space");
    await expect(expand).toBeFocused();
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(collapse).toBeFocused();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
  },
);
