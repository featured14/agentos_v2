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

async function withSidebar(
  directory: string,
  run: (page: Page) => Promise<void>,
) {
  const start = () =>
    electron.launch({
      args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
      env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
    });
  // A fixed palette, chosen in Settings > Appearance: with the clock, a
  // transition minute could change the hover colour while it is being
  // sampled. Saved, then applied on restart.
  const first = await start();
  try {
    const page = await first.firstWindow();
    await page
      .getByRole("complementary", { name: "AgentOS sidebar" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Appearance", exact: true })
      .click();
    const eclipse = page
      .getByRole("group", { name: "Theme" })
      .getByRole("button", { name: "Eclipse", exact: true });
    await eclipse.click();
    await expect(eclipse).toHaveAttribute("aria-pressed", "true");
  } finally {
    await first.close();
  }
  const app = await start();
  try {
    const page = await app.firstWindow();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    await page.mouse.move(400, 30);
    await run(page);
  } finally {
    await app.close();
  }
}

const test = base.extend<{ profile: string; sidebarPage: Page }>({
  profile: async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), "agentos-sidebar-"));
    try {
      await use(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  sidebarPage: async ({ profile }, use) => {
    await withSidebar(profile, use);
  },
});

const coverage = { tag: ["@renderer"] };
const railWidth = 48;
// Eclipse surface-hover (#2c2e39).
const hoverBackground = "rgb(44, 46, 57)";

function sidebarFor(page: Page) {
  return page.getByRole("complementary", { name: "AgentOS sidebar" });
}

function navIconPositions(sidebar: Locator) {
  return sidebar
    .getByRole("navigation", { name: "Primary navigation" })
    .locator("button > svg")
    .evaluateAll((icons) =>
      icons.map((icon) => icon.getBoundingClientRect().x),
    );
}

async function expectWideHeader(sidebar: Locator, trigger: Locator) {
  const panel = (await sidebar.boundingBox())!;
  const toggle = (await trigger.boundingBox())!;
  const logo = sidebar.getByRole("img", { name: "AgentOS" });
  await expect(logo).toHaveJSProperty("naturalWidth", 64);
  const mark = (await logo.boundingBox())!;
  const label = (await sidebar
    .getByText("AGENTOS", { exact: true })
    .boundingBox())!;
  expect(mark.x + mark.width).toBeLessThan(label.x);
  expect(label.x + label.width).toBeLessThan(toggle.x);
  expect(toggle.y + toggle.height / 2).toBeCloseTo(mark.y + mark.height / 2);
  // 8 px inset plus the container's 1 px right border.
  expect(panel.x + panel.width - toggle.x - toggle.width).toBeLessThanOrEqual(
    9,
  );
}

test(
  "starts expanded, collapses to icons, and reopens with the trigger",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const collapse = sidebar.getByRole("button", { name: "Collapse sidebar" });
    const expand = sidebar.getByRole("button", { name: "Expand sidebar" });
    const wordmark = sidebar.getByText("AGENTOS", { exact: true });

    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(wordmark).toBeVisible();
    await expect(collapse).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expectWideHeader(sidebar, collapse);
    const wideWidth = (await sidebar.boundingBox())!.width;
    const expandedIconPositions = await navIconPositions(sidebar);
    // Memory, Settings and System (Tasks lives in the agent header).
    expect(expandedIconPositions).toHaveLength(3);
    await expect(
      sidebar
        .getByRole("navigation", { name: "Primary navigation" })
        .getByRole("button", { name: "Agents", exact: true }),
    ).toHaveCount(0);
    await collapse.click();
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    await expect(wordmark).toBeHidden();
    const collapsedIconPositions = await navIconPositions(sidebar);
    const logo = (await sidebar
      .getByRole("img", { name: "AgentOS" })
      .boundingBox())!;
    const toggle = (await expand.boundingBox())!;
    expect(toggle.y).toBeGreaterThanOrEqual(logo.y + logo.height);
    expect(
      Math.abs(toggle.x + toggle.width / 2 - (logo.x + logo.width / 2)),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(toggle.x + toggle.width / 2 - railWidth / 2),
    ).toBeLessThanOrEqual(1);

    expect(collapsedIconPositions).toHaveLength(expandedIconPositions.length);
    for (const [i, x] of expandedIconPositions.entries()) {
      expect(Math.abs(x - collapsedIconPositions[i]!)).toBeLessThanOrEqual(1);
    }
    await expand.click();
    await page.mouse.move(400, 30);
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(wordmark).toBeVisible();
    await expect(sidebar).toHaveCSS("width", `${wideWidth}px`);
    await expectWideHeader(sidebar, collapse);
  },
);

test(
  "supports Cmd+B and the keyboard-accessible trigger",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const collapse = sidebar.getByRole("button", { name: "Collapse sidebar" });
    const expand = sidebar.getByRole("button", { name: "Expand sidebar" });
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+b" : "Control+b",
    );
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Tab");
    await expect(expand).toBeFocused();
    await page.keyboard.press("Space");
    await expect(collapse).toBeFocused();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
  },
);

test(
  "restores the collapsed state after restarting",
  coverage,
  async ({ profile }) => {
    await withSidebar(profile, async (page) => {
      await sidebarFor(page)
        .getByRole("button", { name: "Collapse sidebar" })
        .click();
      await expect(
        sidebarFor(page).getByRole("button", { name: "Expand sidebar" }),
      ).toHaveAttribute("aria-expanded", "false");
    });
    await withSidebar(profile, async (page) => {
      const sidebar = sidebarFor(page);
      await expect(
        sidebar.getByRole("button", { name: "Expand sidebar" }),
      ).toHaveAttribute("aria-expanded", "false");
      await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    });
  },
);

test(
  "item hover backgrounds stay stable across the expanded and collapsed sidebar",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const settings = sidebar.getByRole("button", {
      name: "Settings",
      exact: true,
    });
    const agents = sidebar
      .getByRole("region", { name: "Agents" })
      .getByRole("button", { name: "Agents", exact: true });
    const memory = sidebar.getByRole("button", {
      name: "Memory",
      exact: true,
    });
    // Tasks moved to the agent page; System is the disabled placeholder.
    const placeholder = sidebar.getByRole("button", {
      name: "System · Coming later",
    });
    const background = (target: Locator) =>
      target.evaluate((element) => getComputedStyle(element).backgroundColor);
    // Samples the background for a while with a still pointer: a blink shows up
    // as a second value.
    const samples = (target: Locator) =>
      target.evaluate(
        (element) =>
          new Promise<string[]>((resolve) => {
            const seen: string[] = [];
            const timer = setInterval(() => {
              seen.push(getComputedStyle(element).backgroundColor);
              if (seen.length === 12) {
                clearInterval(timer);
                resolve([...new Set(seen)]);
              }
            }, 25);
          }),
      );

    for (const mode of ["expanded", "collapsed"] as const) {
      if (mode === "collapsed") {
        await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
        await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
      }
      const box = (await settings.boundingBox())!;
      const icon = (await settings.locator("svg").boundingBox())!;
      const points: Record<string, [number, number]> = {
        icon: [icon.x + icon.width / 2, icon.y + icon.height / 2],
        "left padding": [box.x + 2, box.y + box.height / 2],
        "right end": [box.x + box.width - 3, box.y + box.height / 2],
        "top edge": [box.x + box.width / 2, box.y + 1],
      };
      if (mode === "expanded") {
        const label = (await settings.getByText("Settings").boundingBox())!;
        points.text = [label.x + label.width / 2, label.y + label.height / 2];
      }
      for (const [where, [x, y]] of Object.entries(points)) {
        await page.mouse.move(x, y);
        expect(await samples(settings), `${mode}: Settings ${where}`).toEqual([
          hoverBackground,
        ]);
      }
      // Between Memory and Settings, neither item is hovered.
      const above = (await memory.boundingBox())!;
      await page.mouse.move(
        box.x + box.width / 2,
        (above.y + above.height + box.y) / 2,
      );
      expect(await samples(settings), `${mode}: between items`).toEqual([
        "rgba(0, 0, 0, 0)",
      ]);
      expect(await background(memory)).toBe("rgba(0, 0, 0, 0)");
      await placeholder.hover();
      expect(await samples(placeholder), `${mode}: disabled System`).toEqual([
        "rgba(0, 0, 0, 0)",
      ]);
    }
    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", "256px");
    await agents.hover();
    expect(await samples(agents)).toEqual([hoverBackground]);
  },
);

test(
  "has no Add agent in the sidebar or the top bar, and icon tooltips",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    await expect(page.getByRole("button", { name: /Add agent/ })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("main").locator("header").getByRole("button"),
    ).toHaveCount(0);
    await expect(
      sidebar.getByRole("button", { name: /Add agent/ }),
    ).toHaveCount(0);
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.mouse.move(400, 30);
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    await sidebar
      .getByRole("button", { name: "Settings", exact: true })
      .focus();
    await expect(page.getByRole("tooltip")).toHaveText("Settings");
  },
);

test(
  "hovering collapsed icons shows tooltips without expanding the sidebar",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const nav = sidebar.getByRole("navigation", { name: "Primary navigation" });
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    for (const item of ["Memory", "Settings", "System"]) {
      const live = item === "Settings" || item === "Memory";
      await nav
        .getByRole("button", {
          name: live ? item : `${item} · Coming later`,
          exact: true,
        })
        .locator("svg")
        .hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        live ? item : `${item} · Later`,
      );
      await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
      await expect(
        sidebar.getByRole("button", { name: "Expand sidebar" }),
      ).toHaveAttribute("aria-expanded", "false");
      await page.mouse.move(400, 30);
      await expect(page.getByRole("tooltip")).toBeHidden();
    }
  },
);

test(
  "phantom viewport exits leave hover styling intact",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const collapse = sidebar.getByRole("button", { name: "Collapse sidebar" });
    // The native pointer is still over the main area. A hit-tested move alone
    // must apply the Tailwind hover style, independently of native :hover.
    await collapse.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          clientX: x + width / 2,
          clientY: y + height / 2,
          pointerType: "mouse",
        }),
      );
    });
    await expect(collapse).not.toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await page.evaluate(() => {
      document.dispatchEvent(
        new MouseEvent("mouseleave", { clientX: 0, clientY: 20 }),
      );
    });
    await expect(collapse).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

    await collapse.click();
    await page.mouse.move(400, 30);
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);

    const settings = sidebar.getByRole("button", {
      name: "Settings",
      exact: true,
    });
    await settings.hover();
    await expect(settings).toHaveCSS("background-color", hoverBackground);
    await settings.evaluate((element) => {
      const phantom = { clientX: 418, clientY: -1100, relatedTarget: null };
      element.dispatchEvent(
        new PointerEvent("pointerout", { ...phantom, bubbles: true }),
      );
      element.dispatchEvent(new PointerEvent("pointerleave", phantom));
      document.dispatchEvent(new MouseEvent("mouseleave", phantom));
    });

    await expect(settings).toHaveCSS("background-color", hoverBackground);

    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(settings).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
  },
);

test(
  "hover follows scrolling and replacement under a stationary pointer",
  coverage,
  async ({ sidebarPage: page }) => {
    await page.evaluate(() => {
      const list = document.createElement("div");
      list.dataset.testid = "hover-list";
      list.style.cssText =
        "position: fixed; top: 100px; left: 300px; width: 180px; height: 40px; overflow: auto; z-index: 1000";
      for (const label of ["First row", "Second row"]) {
        const row = document.createElement("button");
        row.textContent = label;
        row.style.cssText = "display: block; width: 100%; height: 40px";
        list.append(row);
      }
      document.body.append(list);
    });

    const list = page.getByTestId("hover-list");
    const first = list.getByRole("button", { name: "First row" });
    const second = list.getByRole("button", { name: "Second row" });
    await first.hover();
    await expect(first).toHaveAttribute("data-hover", "");

    await page.mouse.wheel(0, 40);
    await expect(second).toHaveAttribute("data-hover", "");
    await expect(first).not.toHaveAttribute("data-hover");

    const detached = await second.evaluateHandle((row) => {
      const replacement = row.cloneNode() as HTMLButtonElement;
      replacement.removeAttribute("data-hover");
      replacement.textContent = "Replacement row";
      row.replaceWith(replacement);
      return row;
    });
    await expect(
      list.getByRole("button", { name: "Replacement row" }),
    ).toHaveAttribute("data-hover", "");
    expect(
      await detached.evaluate((row) => row.hasAttribute("data-hover")),
    ).toBe(false);
    await detached.dispose();
  },
);
