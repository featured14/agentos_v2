import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

async function withSidebar(
  directory: string,
  run: (page: Page, app: ElectronApplication) => Promise<void>,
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
    await run(page, app);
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
const railWidth = 58;
const hoverBackground = "rgb(41, 49, 57)";

// Screenshots come from the hidden window, never from a visible launch.
async function capture(app: ElectronApplication, info: TestInfo, name: string) {
  const png = Buffer.from(
    await app.evaluate(async ({ BrowserWindow }) => {
      const capture =
        await BrowserWindow.getAllWindows()[0]!.webContents.capturePage();
      return [...capture.toPNG()];
    }),
  );
  await info.attach(name, { body: png, contentType: "image/png" });
  const output = process.env.AGENTOS_SCREENSHOT_DIR;
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, `${name}.png`), png);
  }
}

// Moves across a menu item, through padding, icon and label text, and checks
// that the item keeps its hover background at every point.
async function expectStableHover(page: Page, item: Locator, label: Locator) {
  const box = (await item.boundingBox())!;
  const text = (await label.boundingBox())!;
  const y = text.y + text.height / 2;
  const points = [
    box.x + 2,
    box.x + 20,
    text.x + 1,
    text.x + text.width / 2,
    text.x + text.width - 1,
    box.x + box.width - 3,
    text.x + text.width / 3,
    box.x + 20,
  ];
  for (const x of points) {
    await page.mouse.move(x, y, { steps: 4 });
    const state = await item.evaluate(
      (element, [x, y]) => ({
        hit: document.elementFromPoint(x, y) === element,
        hover: element.matches(":hover"),
        background: getComputedStyle(element).backgroundColor,
      }),
      [x, y] as const,
    );
    expect(state, `hover at (${x}, ${y})`).toEqual({
      hit: true,
      hover: true,
      background: hoverBackground,
    });
  }
}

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
  expect(panel.x + panel.width - toggle.x - toggle.width).toBeLessThanOrEqual(
    8,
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
    await expect(sidebar).toHaveCSS("width", "58px");
    await expect(wordmark).toBeHidden();
    const collapsedIconPositions = await navIconPositions(sidebar);
    const logo = (await sidebar
      .getByRole("img", { name: "AgentOS" })
      .boundingBox())!;
    const toggle = (await expand.boundingBox())!;
    expect(toggle.y).toBeGreaterThanOrEqual(logo.y + logo.height);
    expect(
      Math.abs(toggle.x + toggle.width / 2 - (logo.x + logo.width / 2)),
    ).toBeLessThan(1);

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
    await expect(sidebar).toHaveCSS("width", "58px");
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
      await expect(sidebar).toHaveCSS("width", "58px");
    });
  },
);

test(
  "keeps the item hover background over icon, label text and padding",
  coverage,
  async ({ profile }, info) => {
    await withSidebar(profile, async (page, app) => {
      const sidebar = sidebarFor(page);
      const settings = sidebar.getByRole("button", {
        name: "Settings",
        exact: true,
      });
      const label = settings.getByText("Settings", { exact: true });
      await expect(settings).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expectStableHover(page, settings, label);
      await page.mouse.move(
        ...(await label
          .boundingBox()
          .then((b) => [b!.x + 4, b!.y + 6] as const)),
      );
      await capture(app, info, "sidebar-hover-label");

      await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
      await page.mouse.move(400, 30);
      await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
      await settings.hover();
      await expect(sidebar).toHaveCSS("width", "228px");
      // No tooltip, hidden or not, may cover the labels in the overlay.
      await expect(page.getByRole("tooltip")).toHaveCount(0);
      await expectStableHover(page, settings, label);
      await capture(app, info, "sidebar-overlay-hover-label");
    });
  },
);

test(
  "hover opens the collapsed rail at once and closes it after a short delay",
  coverage,
  async ({ profile }, info) => {
    await withSidebar(profile, async (page, app) => {
      const sidebar = sidebarFor(page);
      await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
      await page.mouse.move(400, 30);
      await expect(sidebar).toHaveCSS("width", `${railWidth}px`);
      // Record widths per frame in the page so the timing excludes test RPC.
      await sidebar.evaluate((element) => {
        const frames: [number, number][] = [];
        const record = () => {
          frames.push([
            performance.now(),
            element.getBoundingClientRect().width,
          ]);
          requestAnimationFrame(record);
        };
        requestAnimationFrame(record);
        const marks: Record<string, number> = {};
        element.addEventListener("pointerenter", () => {
          marks.enter = performance.now();
        });
        element.addEventListener("pointerleave", () => {
          marks.leave = performance.now();
        });
        Object.assign(window, { sidebarFrames: frames, sidebarMarks: marks });
      });
      const timing = () =>
        page.evaluate(() => {
          const { sidebarFrames: frames, sidebarMarks: marks } =
            window as unknown as {
              sidebarFrames: [number, number][];
              sidebarMarks: { enter: number; leave?: number };
            };
          const after = (since: number, test: (width: number) => boolean) =>
            frames.find(([time, width]) => time >= since && test(width))?.[0];
          const opening = after(marks.enter, (width) => width > 59);
          const opened = after(marks.enter, (width) => width >= 227);
          const closing =
            marks.leave === undefined
              ? undefined
              : after(marks.leave, (width) => width < 227);
          return {
            opening: opening === undefined ? undefined : opening - marks.enter,
            opened: opened === undefined ? undefined : opened - marks.enter,
            closing:
              closing === undefined || marks.leave === undefined
                ? undefined
                : closing - marks.leave,
          };
        });

      // No click: entering the rail is enough.
      await page.mouse.move(railWidth - 10, 300);
      await expect(sidebar).toHaveCSS("width", "228px");
      const open = await timing();
      expect(open.opening).toBeLessThanOrEqual(100);
      expect(open.opened).toBeLessThanOrEqual(250);
      await capture(app, info, "sidebar-hover-open");

      await page.mouse.move(400, 300);
      await expect
        .poll(async () => (await sidebar.boundingBox())?.width)
        .toBe(railWidth);
      const closed = await timing();
      expect(closed.closing).toBeGreaterThanOrEqual(100);
      expect(closed.closing).toBeLessThanOrEqual(400);
    });
  },
);

test(
  "has no Add agent button in the sidebar",
  coverage,
  async ({ sidebarPage: page }) => {
    const sidebar = sidebarFor(page);
    await expect(
      sidebar.getByRole("button", { name: /Add agent/ }),
    ).toHaveCount(0);
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(
      sidebar.getByRole("button", { name: /Add agent/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add agent" })).toHaveCount(
      0,
    );
  },
);
