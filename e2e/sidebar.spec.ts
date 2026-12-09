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
  const app = await electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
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
const hoverBackground = "rgb(41, 49, 57)";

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
  const mark = (await logo.boundingBox())!;
  const label = (await logo
    .getByText("GENTOS", { exact: true })
    .boundingBox())!;
  expect(label.x + label.width).toBeLessThan(toggle.x);
  expect(toggle.y).toBeCloseTo(mark.y);
  // 8 px inset plus the container's 1 px right border.
  expect(panel.x + panel.width - toggle.x - toggle.width).toBeLessThanOrEqual(
    9,
  );
}

test(
  "starts expanded, collapses to icons, and pins open from the overlay",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const collapse = sidebar.getByRole("button", { name: "Collapse sidebar" });
    const expand = sidebar.getByRole("button", { name: "Expand sidebar" });
    const wordmark = sidebar
      .getByRole("img", { name: "AgentOS" })
      .getByText("GENTOS", { exact: true });

    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(wordmark).toBeVisible();
    await expect(collapse).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expectWideHeader(sidebar, collapse);
    const wideWidth = (await sidebar.boundingBox())!.width;
    const expandedIconPositions = await navIconPositions(sidebar);
    expect(expandedIconPositions).toHaveLength(4);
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

    await page.mouse.move(15, 20);
    await expect(sidebar).toHaveCSS("width", `${wideWidth}px`);
    await expect(wordmark).toBeVisible();
    const overlayIconPositions = await navIconPositions(sidebar);
    for (const positions of [collapsedIconPositions, overlayIconPositions]) {
      expect(positions).toHaveLength(expandedIconPositions.length);
      for (const [i, x] of expandedIconPositions.entries()) {
        expect(Math.abs(x - positions[i]!)).toBeLessThanOrEqual(1);
      }
    }
    await expectWideHeader(sidebar, expand);
    await expand.click();
    await page.mouse.move(400, 30);
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(wordmark).toBeVisible();
  },
);

test(
  "hover opens from across the rail and stays open across the full overlay",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const main = page.getByRole("main");
    const width = (await sidebar.boundingBox())!.width;
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.mouse.move(400, 30);
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    const expectOverlayClosed = () =>
      expect
        .poll(async () =>
          Math.abs(((await sidebar.boundingBox())?.width ?? 0) - railWidth),
        )
        .toBeLessThanOrEqual(1);
    const content = await main.boundingBox();
    const height = (await sidebar.boundingBox())!.height;
    const rows = [
      ...new Set([
        1,
        25,
        62,
        ...Array.from(
          { length: Math.floor((height - 1) / 24) },
          (_, i) => (i + 1) * 24,
        ),
        height - 2,
      ]),
    ];

    // Enter independently at different heights and both edges of the collapsed rail.
    // Each entry waits for a full open and delayed close, so use a coarser grid
    // here; the hit-test sweep below checks every row.
    const entryRows = rows.filter(
      (y, i) => i < 3 || y % 96 === 0 || i === rows.length - 1,
    );
    for (const [i, y] of entryRows.entries()) {
      await page.mouse.move(i % 2 === 0 ? 1 : railWidth - 1, y);
      await expect(sidebar).toHaveCSS("width", `${width}px`);
      await page.mouse.move(400, 30);
      await expectOverlayClosed();
    }

    await page.mouse.move(1, 1);
    await expect(sidebar).toHaveCSS("width", `${width}px`);
    for (const [i, y] of rows.entries()) {
      const columns = [
        1,
        18,
        38,
        railWidth - 1,
        railWidth + 1,
        ...Array.from(
          { length: Math.floor((width - railWidth - 2) / 24) },
          (_, j) => railWidth + (j + 1) * 24,
        ),
        width - 2,
        width - 1,
      ];
      if (i % 2) columns.reverse();
      for (const x of columns) {
        await page.mouse.move(x, y);
        // A hit test catches holes immediately, even while the delayed close masks them.
        expect(
          await sidebar.evaluate(
            (element, [x, y]) =>
              element.contains(document.elementFromPoint(x, y)) &&
              element.getBoundingClientRect().width,
            [x, y] as const,
          ),
          `sidebar at (${x}, ${y})`,
        ).toBe(width);
      }
    }

    expect(await main.boundingBox()).toEqual(content);
    await page.mouse.move(400, 30);
    await expectOverlayClosed();
    expect(await main.boundingBox()).toEqual(content);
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
  "hover opens the collapsed rail within 250 ms, without a click",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.mouse.move(400, 30);
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    // Time from the pointer entering to the overlay state, measured in the page,
    // plus the CSS width transition that follows it. React handles pointerover,
    // which fires before pointerenter, so time from the first pointerover.
    await sidebar.evaluate((element) => {
      const wrapper = element.closest('[data-slot="sidebar"]')!;
      const probe = window as unknown as { peekLatency?: Promise<number> };
      probe.peekLatency = new Promise<number>((resolve) => {
        let entered: number | undefined;
        window.addEventListener(
          "pointerover",
          (event) => {
            if (entered === undefined && element.contains(event.target as Node))
              entered = event.timeStamp;
          },
          { capture: true },
        );
        new MutationObserver((_, observer) => {
          if (wrapper.getAttribute("data-peek") !== "true") return;
          observer.disconnect();
          resolve(performance.now() - (entered ?? Number.NaN));
        }).observe(wrapper, { attributes: true });
      });
    });
    await page.mouse.move(20, 300);
    const latency = await page.evaluate(
      () => (window as unknown as { peekLatency: Promise<number> }).peekLatency,
    );
    const { duration, delay } = await sidebar.evaluate((element) => {
      const style = getComputedStyle(element);
      const index = style.transitionProperty.split(", ").indexOf("width");
      // Shorter transition lists repeat, as in CSS.
      const at = (list: string) => {
        const values = list.split(", ");
        return parseFloat(values[index % values.length]!);
      };
      return {
        duration: at(style.transitionDuration),
        delay: at(style.transitionDelay),
      };
    });
    expect(delay).toBe(0);
    expect(duration).toBeLessThanOrEqual(0.2);
    expect(latency + (delay + duration) * 1000).toBeLessThan(250);
    await expect(sidebar).toHaveCSS("width", "256px");
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Agents" }),
    ).toBeVisible();
  },
);

test(
  "item hover backgrounds stay stable across the item and the overlay",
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
      name: "Memory · Coming later",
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

    for (const mode of ["pinned", "overlay"] as const) {
      if (mode === "overlay") {
        await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
        await page.mouse.move(400, 30);
        await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
        // Enter on the icon of the collapsed item.
        const icon = (await settings.locator("svg").boundingBox())!;
        await page.mouse.move(
          icon.x + icon.width / 2,
          icon.y + icon.height / 2,
        );
        await expect(sidebar).toHaveCSS("width", "256px");
      }
      const box = (await settings.boundingBox())!;
      const icon = (await settings.locator("svg").boundingBox())!;
      const text = (await settings.getByText("Settings").boundingBox())!;
      const points = {
        icon: [icon.x + icon.width / 2, icon.y + icon.height / 2],
        text: [text.x + text.width / 2, text.y + text.height / 2],
        "left padding": [box.x + 2, box.y + box.height / 2],
        "right end": [box.x + box.width - 3, box.y + box.height / 2],
        "top edge": [box.x + box.width / 2, box.y + 1],
      };
      for (const [where, [x, y]] of Object.entries(points)) {
        await page.mouse.move(x!, y!);
        expect(await samples(settings), `${mode}: Settings ${where}`).toEqual([
          hoverBackground,
        ]);
        await expect(sidebar).toHaveCSS("width", "256px");
      }
      // Between Memory and Settings: neither is hovered, the overlay stays open.
      const above = (await memory.boundingBox())!;
      await page.mouse.move(box.x + 40, (above.y + above.height + box.y) / 2);
      expect(await samples(settings), `${mode}: between items`).toEqual([
        "rgba(0, 0, 0, 0)",
      ]);
      expect(await background(memory)).toBe("rgba(0, 0, 0, 0)");
      await expect(sidebar).toHaveCSS("width", "256px");
      // Disabled items never show a hover background.
      await memory.hover({ force: true });
      expect(await samples(memory), `${mode}: disabled Memory`).toEqual([
        "rgba(0, 0, 0, 0)",
      ]);
      await agents.hover();
      expect(await samples(agents), `${mode}: Agents`).toEqual([
        hoverBackground,
      ]);
    }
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
  "keyboard focus keeps the hover overlay open after the pointer leaves",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    const agents = sidebar
      .getByRole("region", { name: "Agents" })
      .getByRole("button", { name: "Agents", exact: true });
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.mouse.move(400, 30);
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    await page.mouse.move(20, 300);
    await expect(sidebar).toHaveCSS("width", "256px");
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      if (
        await agents.evaluate((element) => element === document.activeElement)
      )
        break;
    }
    await expect(agents).toBeFocused();
    await page.mouse.move(600, 400);
    // A negative check: the close delay is 150 ms, so wait past it.
    await page.waitForTimeout(500);
    await expect(sidebar).toHaveCSS("width", "256px");
    await expect(agents).toBeVisible();
    await expect(agents).toBeFocused();
    // Once focus leaves too, the overlay closes.
    await page.getByRole("main").click({ position: { x: 300, y: 400 } });
    await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
    await expect(agents).toBeHidden();
  },
);

test(
  "phantom viewport exits leave hover styling and the sidebar peek intact",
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
    await page.mouse.move(20, 20);
    await expect(sidebar).toHaveCSS("width", "256px");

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

    // Wait past the sidebar's 150 ms close delay.
    await page.waitForTimeout(300);
    await expect(settings).toHaveCSS("background-color", hoverBackground);
    await expect(sidebar).toHaveCSS("width", "256px");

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
