import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
} from "@playwright/test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { insertTurnSql, seedChat } from "./seed-chat";
import type { Page } from "@playwright/test";
import type { Shell } from "../src/shared/shell";

const avatarImage = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIurEXAANnAegN//rlAAAAAElFTkSuQmCC",
  "base64",
);

// Two generated 16×16 VP8 frames. No external video asset is needed by QA.
const avatarClip = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIWEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggIA7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDBXQYxMYXZmNjEuNy4xMDBEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIern+FjCJSe2cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QdzWUA4JCwgRC6gRCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAwc3PWY8CLY8WIern+FjCJSe1nyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z12OeBAKO8gQAAgLACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4Agz9KAD+/00S//xYV/FhX8WFf/FhX/z8zu3F/OYAo5WBAfQAsQEABRCsABgAGFgv9AAIAAAcU7trkbuPs4EAt4r3gQHxggGj8IED",
  "base64",
);

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
}

async function expectBackground(app: ElectronApplication) {
  expect(
    await app.evaluate(({ app, BrowserWindow }) => ({
      windows: BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        focused: window.isFocused(),
      })),
      dockVisible: app.dock?.isVisible() ?? false,
    })),
  ).toEqual({
    windows: [{ visible: false, focused: false }],
    dockVisible: false,
  });
}

// The agent cards sit centred in the main area, and the Active badge is out of
// flow: every avatar starts level with the add card's placeholder circle and
// the badge never touches it.
async function expectAgentsLayout(main: Locator) {
  const grid = main.locator('[data-slot="card"]').first().locator("..");
  await expect
    .poll(() =>
      grid.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const left = box.left + parseFloat(style.paddingLeft);
        const right = box.right - parseFloat(style.paddingRight);
        const cards = Array.from(element.children, (child) =>
          child.getBoundingClientRect(),
        );
        const start = Math.min(...cards.map((card) => card.left));
        const end = Math.max(...cards.map((card) => card.right));
        return Math.round(Math.abs(start - left - (right - end)));
      }),
    )
    .toBeLessThanOrEqual(1);
  // The add card's placeholder circle is the reference: no badge there.
  const placeholder = await grid.evaluate((element) => {
    const card = element.lastElementChild!;
    const circle = card.querySelector("button > span")!;
    return (
      circle.getBoundingClientRect().top - card.getBoundingClientRect().top
    );
  });
  const cards = main.getByRole("region", { name: /./ });
  for (const card of await cards.all()) {
    await expect(card.getByText("Active", { exact: true })).toBeVisible();
  }
  const offsets = await cards.evaluateAll((cards) =>
    cards.map((card) => {
      const avatar = card.querySelector('[data-slot="avatar"]')!;
      const badge = card.querySelector('[data-slot="badge"]') as HTMLElement;
      const top = () =>
        avatar.getBoundingClientRect().top - card.getBoundingClientRect().top;
      const withBadge = top();
      badge.style.display = "none";
      const withoutBadge = top();
      badge.style.display = "";
      // Distance from the avatar circle's centre to the badge rectangle.
      const circle = avatar.getBoundingClientRect();
      const rect = badge.getBoundingClientRect();
      const x = circle.left + circle.width / 2;
      const y = circle.top + circle.height / 2;
      const dx = Math.max(rect.left - x, 0, x - rect.right);
      const dy = Math.max(rect.top - y, 0, y - rect.bottom);
      return {
        withBadge,
        withoutBadge,
        clearance: Math.hypot(dx, dy) - circle.width / 2,
      };
    }),
  );
  for (const offset of offsets) {
    expect(offset.withBadge).toBe(offset.withoutBadge);
    expect(offset.withBadge).toBeCloseTo(placeholder, 1);
    expect(offset.clearance).toBeGreaterThan(0);
  }
}

// Samples on every frame while `action` runs: the newest main view (the one
// AnimatePresence brings in), its opacity and vertical offset, the chat
// panel's width when it is open, how many views are on screen and the
// opacity of the oldest, and whether they all share one layout box.
async function sampleFrames(page: Page, action: () => Promise<void>) {
  type Sample = {
    view: string;
    opacity: number;
    y: number;
    width: number;
    views: number;
    oldest: number;
    aligned: boolean;
  };
  type Probe = { samples: Sample[]; done: boolean };
  await page.evaluate(() => {
    const probe: Probe = { samples: [], done: false };
    (window as unknown as { probe: Probe }).probe = probe;
    const start = performance.now();
    const tick = () => {
      const views = document.querySelectorAll<HTMLElement>("[data-view]");
      const view = views[views.length - 1];
      if (view) {
        const style = getComputedStyle(view);
        probe.samples.push({
          view: view.dataset.view ?? "",
          opacity: Number(style.opacity),
          y: new DOMMatrixReadOnly(style.transform).m42,
          width:
            document.getElementById("agent-chat")?.getBoundingClientRect()
              .width ?? 0,
          views: views.length,
          oldest: Number(getComputedStyle(views[0]!).opacity),
          aligned: Array.from(views).every(
            (other) =>
              other.offsetTop === view.offsetTop &&
              other.offsetLeft === view.offsetLeft &&
              other.offsetWidth === view.offsetWidth &&
              other.offsetHeight === view.offsetHeight,
          ),
        });
      }
      if (performance.now() - start < 700) requestAnimationFrame(tick);
      else probe.done = true;
    };
    requestAnimationFrame(tick);
  });
  await action();
  await page.waitForFunction(
    () => (window as unknown as { probe: Probe }).probe.done,
  );
  return page.evaluate(
    () => (window as unknown as { probe: Probe }).probe.samples,
  );
}

// Opens the Agents page from the sidebar. The Agents label is hidden in the
// collapsed rail, so a collapsed sidebar is expanded for the click and then
// collapsed again, leaving the persisted state as it was.
async function openAgents(page: Page) {
  const expand = page.getByRole("button", { name: "Expand sidebar" });
  const collapse = page.getByRole("button", { name: "Collapse sidebar" });
  const agents = page.getByRole("button", { name: "Agents", exact: true });
  await expect(expand.or(collapse)).toBeVisible();
  const wasCollapsed = await expand.isVisible();
  if (wasCollapsed) {
    await expand.click();
    await expect(collapse).toBeVisible();
  }
  await agents.click();
  if (wasCollapsed) {
    await collapse.click();
    await expect(expand).toBeVisible();
  }
}

const coverage = {
  tag: [
    "@main",
    "@preload",
    "@renderer",
    "@storage",
    "@agent-registry",
    "@runtimes",
  ],
};

test("runtime gate, wizard and persistence", coverage, async ({}, info) => {
  // Settled screenshots, transition frame sequences and the restarts around
  // agent deletion need more than 30 s.
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(tmpdir(), "agentos-shell-"));
  let app: ElectronApplication | undefined;
  async function capture(name: string, instance: ElectronApplication) {
    const png = Buffer.from(
      await instance.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw new Error("Electron window missing");
        // Let enter animations (up to 250 ms) settle, then let the hidden
        // window paint: it can hand back its previous frame otherwise.
        await window.webContents.executeJavaScript(
          "new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
        );
        const capture = await window.webContents.capturePage();
        if (capture.isEmpty()) throw new Error("Background capture is empty");
        return [...capture.toPNG()];
      }),
    );
    await save(name, png);
  }
  async function save(name: string, png: Buffer) {
    const path = info.outputPath(`${name}.png`);
    await writeFile(path, png);
    await info.attach(name, { path, contentType: "image/png" });
    // The host test runner keeps AGENTOS_E2E_ARTIFACT_DIR after its checkout is removed.
    const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
    const output =
      process.env.AGENTOS_SCREENSHOT_DIR ??
      (artifacts && join(artifacts, "screenshots"));
    if (output) {
      await mkdir(output, { recursive: true });
      await writeFile(join(output, `${name}.png`), png);
    }
  }
  // Captures frames as fast as the window allows while `action` runs, to
  // check the intermediate states of a transition. Frame 00 is the start.
  // A busy machine captures fewer frames in the window, so it keeps going
  // until it has at least three: a start, a middle and an end.
  async function captureSequence(
    name: string,
    instance: ElectronApplication,
    action: () => Promise<void>,
    milliseconds = 450,
  ) {
    const frames = instance.evaluate(
      async ({ BrowserWindow }, milliseconds) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw new Error("Electron window missing");
        const shots: string[] = [];
        const start = Date.now();
        while (Date.now() - start < milliseconds || shots.length < 3)
          shots.push(
            (await window.webContents.capturePage()).toPNG().toString("base64"),
          );
        return shots;
      },
      milliseconds,
    );
    await action();
    const shots = await frames;
    expect(shots.length).toBeGreaterThanOrEqual(3);
    for (const [index, shot] of shots.entries())
      await save(
        `${name}-${String(index).padStart(2, "0")}`,
        Buffer.from(shot, "base64"),
      );
  }

  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    const cspErrors: string[] = [];
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        /content.security.policy/i.test(message.text())
      ) {
        cspErrors.push(message.text());
      }
    });
    await expectBackground(app);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(
      page.getByRole("list", { name: "Startup checks" }),
    ).toBeVisible();
    await capture("01-startup", app);
    await expect(
      page.getByRole("heading", { name: "Control Center" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Collapse sidebar" }),
    ).toHaveAttribute("aria-expanded", "true");
    await capture("02-empty", app);
    const gap = page.locator('[data-slot="sidebar-gap"]');
    const sidebar = page.getByRole("complementary", {
      name: "AgentOS sidebar",
    });
    await page.evaluate(() => {
      const gap = document.querySelector('[data-slot="sidebar-gap"]');
      gap?.addEventListener("transitionend", (event) => {
        if (
          event instanceof TransitionEvent &&
          event.propertyName === "width" &&
          event.target === gap
        )
          gap.setAttribute("data-width-duration", String(event.elapsedTime));
      });
    });
    await captureSequence("seq-sidebar-collapse", app, () =>
      page.getByRole("button", { name: "Collapse sidebar" }).click(),
    );
    await expect
      .poll(async () => Math.round((await gap.boundingBox())?.width ?? 0))
      .toBe(48);
    await expect(gap).toHaveAttribute("data-width-duration", /^0\.2/);
    await page.mouse.move(400, 180);
    await capture("02b-rail", app);

    const addAgent = page.getByRole("button", { name: "Add agent" });
    const agents = sidebar.getByRole("region", { name: "Agents" });
    // No Add agent anywhere until a runtime account is verified.
    await expect(addAgent).toHaveCount(0);
    await gap.evaluate((element) =>
      element.removeAttribute("data-width-duration"),
    );
    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(gap).toHaveAttribute("data-width-duration", /^0\.2/);
    await agents.getByRole("button", { name: "Agents", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Connect a runtime first" }),
    ).toBeVisible();
    // Sample Settings from a settled Agents view, as when Agents opens at startup.
    await expect(page.locator("[data-view]")).toHaveCount(1);
    await expect(page.locator('[data-view="agents"]')).toHaveCSS(
      "opacity",
      "1",
    );
    await test.step("fades and lifts the next view in", async () => {
      let samples: Awaited<ReturnType<typeof sampleFrames>> = [];
      await captureSequence("seq-view-settings", app!, async () => {
        samples = await sampleFrames(page, () =>
          page
            .getByRole("button", { name: "Connect a runtime", exact: true })
            .click(),
        );
      });
      const settings = samples.filter(({ view }) => view === "settings");
      expect(
        settings.some(({ opacity }) => opacity > 0.05 && opacity < 0.95),
      ).toBe(true);
      expect(settings.some(({ y }) => y > 0.5 && y < 5.5)).toBe(true);
      expect(settings.at(-1)).toMatchObject({ opacity: 1, y: 0 });
      // The views cross-fade: the new one comes in while the old one is still
      // fading out (it doesn't wait for it), in exactly the same place.
      expect(
        samples.filter(({ view, oldest }) => view !== "settings" && oldest < 1),
      ).toEqual([]);
      expect(samples.some(({ views }) => views === 2)).toBe(true);
      expect(samples.every(({ aligned }) => aligned)).toBe(true);
      // The new view starts moving in the first frames after it mounts.
      expect(settings.slice(0, 3).some(({ opacity }) => opacity > 0.02)).toBe(
        true,
      );
    });
    await expect(
      page.getByRole("heading", { name: "Accounts", level: 2 }),
    ).toBeVisible();
    const codex = page.getByRole("region", { name: "Codex" });
    const claude = page.getByRole("region", { name: "Claude Code" });
    for (const card of [codex, claude]) {
      await expect(card).toHaveAttribute("data-slot", "card");
      await expect(card).toHaveCSS("padding-top", "16px");
      await expect(card).toHaveCSS("row-gap", "12px");
      await expect(card.getByText("/fixture/", { exact: false })).toHaveCount(
        0,
      );
      await expect
        .poll(async () => {
          const [bounds, title, version] = await Promise.all([
            card.boundingBox(),
            card.getByRole("heading", { level: 3 }).boundingBox(),
            card.getByText("v1.2.3").boundingBox(),
          ]);
          return (
            bounds !== null &&
            title !== null &&
            version !== null &&
            Math.abs(
              title.y + title.height / 2 - (version.y + version.height / 2),
            ) <= 1 &&
            Math.abs(title.x - (bounds.x + 17)) <= 1 &&
            Math.abs(
              version.x + version.width - (bounds.x + bounds.width - 17),
            ) <= 1
          );
        })
        .toBe(true);
    }
    const defaultModel = codex.getByRole("combobox", { name: "Default Model" });
    const defaultEffort = codex.getByRole("combobox", {
      name: "Default Effort",
    });
    const addAccount = codex.getByRole("button", { name: "Add account" });
    await expect(defaultModel).toBeDisabled();
    await expect(defaultEffort).toBeDisabled();
    await expect(addAccount).toHaveAttribute("data-size", "sm");
    await addAccount.click();
    await codex.getByRole("textbox", { name: "Account label" }).fill("Work");
    await codex.getByRole("button", { name: "Sign in", exact: true }).click();
    const connected = codex.getByText("Connected", { exact: true });
    await expect(connected).toBeVisible();
    await expect(connected).toHaveAttribute("data-variant", "success");
    // Status colours stay the same in every circadian phase.
    await expect(connected).toHaveCSS("color", "rgb(154, 214, 169)");
    await expect(defaultModel).toHaveText("Fixture live model");
    for (const name of ["Default Model", "Default Effort"]) {
      const label = codex.locator("label").filter({ hasText: name });
      const combo = codex.getByRole("combobox", { name });
      await expect
        .poll(
          async () => {
            const [a, b] = await Promise.all([
              label.boundingBox(),
              combo.boundingBox(),
            ]);
            return (
              a !== null &&
              b !== null &&
              a.x + a.width <= b.x &&
              Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) <= 1
            );
          },
          { message: `${name} label and combobox share a row` },
        )
        .toBe(true);
    }
    await expect
      .poll(async () => {
        const [title, model, effort, list] = await Promise.all([
          codex.getByRole("heading", { name: "Codex" }).boundingBox(),
          defaultModel.boundingBox(),
          defaultEffort.boundingBox(),
          codex.getByRole("heading", { name: "Accounts" }).boundingBox(),
        ]);
        return (
          title !== null &&
          model !== null &&
          effort !== null &&
          list !== null &&
          model.x + model.width <= effort.x &&
          Math.abs(model.y - effort.y) <= 1 &&
          title.y + title.height <= model.y &&
          model.y + model.height <= list.y
        );
      })
      .toBe(true);
    await expect(
      page
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Accounts", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    const accountActions = codex.getByRole("button", {
      name: "Actions for Work",
    });
    const menu = page.getByRole("menu");
    const modelWarning = codex.getByText("Models unavailable", { exact: true });
    await expect(modelWarning).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Re-check" })).toHaveCount(
      0,
    );
    await accountActions.press("Enter");
    await expect(
      menu.getByRole("menuitem", { name: "Re-check" }),
    ).toBeVisible();
    await menu.getByRole("menuitem", { name: "Refresh models" }).click();
    await expect(modelWarning).toBeVisible();
    await modelWarning.hover();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Could not load the model catalog. Showing the last known models.",
    );
    await expect(defaultModel).toHaveText("Fixture live model");
    await accountActions.press("Enter");
    const removeAccount = menu.getByRole("menuitem", {
      name: "Remove",
      exact: true,
    });
    await expect(removeAccount).toHaveAttribute("data-variant", "destructive");
    await removeAccount.click();
    await expect(menu).toBeHidden();
    const confirmRemoval = codex.getByRole("button", {
      name: "Confirm removal",
    });
    await expect(confirmRemoval).toBeVisible();
    // While it fades out, the confirmation is already inert: a late click
    // can't remove the account.
    expect(
      await page.evaluate(async () => {
        const button = (name: string) =>
          Array.from(document.querySelectorAll("button")).find(
            (element) => element.textContent?.trim() === name,
          )!;
        const confirm = button("Confirm removal");
        button("Keep account").click();
        await new Promise(requestAnimationFrame);
        return {
          fading: confirm.isConnected,
          inert: !!confirm.closest("[inert]"),
        };
      }),
    ).toEqual({ fading: true, inert: true });
    await expect(confirmRemoval).toBeHidden();
    await expect(connected).toBeVisible();
    await capture("03b-settings", app);
    await expect(
      page.getByRole("button", { name: "Continue to Agents" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Detect CLIs again" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Gemini and Grok", { exact: false }),
    ).toHaveCount(0);
    await agents.getByRole("button", { name: "Agents", exact: true }).click();
    await expect(addAgent).toBeVisible();
    await expect(addAgent).toHaveCount(1);
    const versionFile = join(directory, "codex-version");
    await writeFile(versionFile, "error");
    await sidebar
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(page.getByRole("alert")).toHaveText(
      "Could not detect available runtimes.",
    );
    await expect(codex.getByText("v1.2.3")).toBeVisible();
    await expect(connected).toBeVisible();
    await writeFile(versionFile, "1.2.4");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(codex.getByText("v1.2.4")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await writeFile(versionFile, "1.2.5");
    await agents.getByRole("button", { name: "Agents", exact: true }).click();
    await test.step("follows Reduce Motion: fades only, no movement", async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const samples = await sampleFrames(page, () =>
        sidebar.getByRole("button", { name: "Settings", exact: true }).click(),
      );
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const settings = samples.filter(({ view }) => view === "settings");
      expect(
        settings.some(({ opacity }) => opacity > 0.05 && opacity < 0.95),
      ).toBe(true);
      expect(settings.filter(({ y }) => y > 0.5 && y < 5.5)).toEqual([]);
    });
    await expect(codex.getByText("v1.2.5")).toBeVisible();
    await agents.getByRole("button", { name: "Agents", exact: true }).click();
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await capture("03c-no-agents", app);
    await expect(addAgent).toBeVisible();
    cspErrors.length = 0;
    const dialog = page.getByRole("dialog", { name: "Add agent" });
    const behind = page.locator('[data-slot="sidebar-wrapper"]');
    await test.step("morphs the add card into a modal over the Agents view", async () => {
      // The dialog content fades in with the morph, not after it.
      await page.evaluate(() => {
        const frames: number[] = [];
        Object.assign(window, { dialogFrames: frames });
        const start = performance.now();
        const tick = () => {
          const content = document.querySelector<HTMLElement>(
            '[role="dialog"] > div',
          );
          if (content) frames.push(Number(getComputedStyle(content).opacity));
          if (performance.now() - start < 700) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await captureSequence(
        "seq-morph-add-open",
        app!,
        () => addAgent.click(),
        600,
      );
      const contentFrames = await page.evaluate(
        () => (window as unknown as { dialogFrames: number[] }).dialogFrames,
      );
      expect(contentFrames.slice(0, 3).some((opacity) => opacity > 0.02)).toBe(
        true,
      );
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(dialog).toHaveAccessibleDescription(
        "Set up a local chat agent.",
      );
      // One view: the Agents page stays behind the dialog, out of reach.
      await expect(
        page.getByRole("heading", { name: "Agents", level: 1 }),
      ).toBeAttached();
      await expect(behind).toHaveAttribute("inert", "");
      await expect(page.locator("style")).toHaveCount(0);
      await capture("04-add-dialog", app!);
      // Unchanged settings close straight away, back into the add card.
      await captureSequence(
        "seq-morph-escape",
        app!,
        () => page.keyboard.press("Escape"),
        600,
      );
      await expect(dialog).toHaveCount(0);
      await expect(behind).not.toHaveAttribute("inert");
      await expect(addAgent).toBeFocused();
    });
    await addAgent.click();
    await expect(
      page.getByRole("heading", { name: "Set the identity" }),
    ).toBeFocused();
    await expect
      .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
      .toBe(48);
    await capture("04-identity", app);
    await expect(page.getByText("Step 1 of 5")).toBeVisible();
    const persona = page.getByRole("textbox", {
      name: "Persona prompt (optional)",
    });
    await expect(persona).toBeEmpty();
    await expect(page.locator("style[data-tiptap-style]")).toHaveCount(0);
    const next = page.getByRole("button", { name: "Continue", exact: true });
    await next.click();
    await expect(page.getByRole("alert")).toHaveText(
      "Enter a name for your agent.",
    );
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Mira");
    await test.step("asks before discarding unsaved changes", async () => {
      const discard = page.getByRole("alertdialog", {
        name: "Discard unsaved changes?",
      });
      await page.keyboard.press("Escape");
      await expect(discard).toBeVisible();
      await expect(
        discard.getByRole("button", { name: "Keep editing" }),
      ).toBeFocused();
      await capture("04-discard-confirm", app!);
      // Escape dismisses the confirmation, not the dialog, and focus goes
      // back to the field it came from.
      await page.keyboard.press("Escape");
      await expect(discard).toHaveCount(0);
      await expect(dialog).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Name", exact: true }),
      ).toBeFocused();
      // Escape in the persona's link field only closes that field.
      await persona.click();
      await dialog.getByRole("button", { name: "Link", exact: true }).click();
      const linkUrl = dialog.getByRole("textbox", { name: "Link URL" });
      await linkUrl.click();
      await page.keyboard.press("Escape");
      await expect(linkUrl).toHaveCount(0);
      await expect(discard).toHaveCount(0);
      await expect(dialog).toBeVisible();
      await page.getByRole("textbox", { name: "Name", exact: true }).focus();
      await page.mouse.click(8, 8);
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Keep editing" }).click();
      await expect(
        page.getByRole("textbox", { name: "Name", exact: true }),
      ).toBeFocused();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Keep editing" }).click();
      await expect(discard).toHaveCount(0);
      await expect(
        page.getByRole("textbox", { name: "Name", exact: true }),
      ).toHaveValue("Mira");
    });
    await page.getByRole("button", { name: "Blue", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Blue", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    const customColour = page.getByRole("button", { name: "Custom colour" });
    const colourPopover = page.locator('[data-slot="popover-content"]');
    await expect(colourPopover).toHaveCount(0);
    await customColour.click();
    await expect(colourPopover).toBeVisible();
    await expect
      .poll(async () => {
        const [trigger, content] = await Promise.all([
          customColour.boundingBox(),
          colourPopover.boundingBox(),
        ]);
        return (
          trigger !== null &&
          content !== null &&
          Math.abs(content.x - trigger.x) <= 1 &&
          content.y >= trigger.y + trigger.height
        );
      })
      .toBe(true);
    await capture("04b-colour-popover", app);
    const hexColour = page.getByRole("textbox", { name: "Hex colour" });
    const saturation = page.getByRole("slider", { name: "Saturation" });
    const brightness = page.getByRole("slider", { name: "Brightness" });
    const hue = page.getByRole("slider", { name: "Hue" });
    await expect(hue).toHaveAttribute("aria-valuenow", "218");
    await hexColour.fill("#ff0000");
    await expect(hue).toHaveAttribute("aria-valuenow", "0");
    await saturation.press("ArrowLeft");
    await expect(saturation).toHaveAttribute("aria-valuenow", "99");
    await expect(hexColour).toHaveValue("#ff0303");
    await brightness.press("ArrowDown");
    await expect(brightness).toHaveAttribute("aria-valuenow", "99");
    await hue.press("ArrowRight");
    await expect(hue).toHaveAttribute("aria-valuenow", "1");

    const area = saturation.locator("..");
    await area.scrollIntoViewIfNeeded();
    await expect(area).toHaveCSS("background-image", /linear-gradient/);
    const box = (await area.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 2, box.y - 2, { steps: 4 });
    await page.mouse.up();
    await expect(saturation).toHaveAttribute("aria-valuenow", "100");
    await expect(brightness).toHaveAttribute("aria-valuenow", "100");
    // Clicking the area hands keyboard control to its slider.
    await expect(saturation).toBeFocused();
    await expect(colourPopover).toBeVisible();
    await hue.scrollIntoViewIfNeeded();
    const hueBox = (await hue.boundingBox())!;
    await page.mouse.move(
      hueBox.x + hueBox.width / 2,
      hueBox.y + hueBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(hueBox.x - 2, hueBox.y + hueBox.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(hexColour).toHaveValue("#ff0000");
    await expect(
      page.locator('[data-slot="avatar-fallback"]').last(),
    ).toHaveCSS("background-color", "rgb(255, 0, 0)");
    await hexColour.fill("#abcdef");
    await expect(
      page.locator('[data-slot="avatar-fallback"]').last(),
    ).toHaveCSS("background-color", "rgb(171, 205, 239)");
    await page.keyboard.press("Escape");
    await expect(colourPopover).toHaveCount(0);
    await expect(customColour).toContainText("#abcdef");
    await persona.click();
    const bold = page.getByRole("button", { name: "Bold", exact: true });
    await bold.click();
    await page.keyboard.type("Work carefully");
    await bold.click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("## Style");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- Be concise");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Cite sources");
    await expect(persona.locator("strong")).toHaveText("Work carefully");
    await expect(persona.locator("h2")).toHaveText("Style");
    await expect(persona.locator("li")).toHaveCount(2);
    await capture("04c-identity-filled", app);
    expect(cspErrors).toEqual([]);
    await captureSequence("seq-wizard-step", app, () => next.click());
    // Motion styles elements through the DOM style API: no <style> elements.
    await expect(page.locator("style")).toHaveCount(0);
    await capture("04d-avatar-empty", app);
    await expect(page.getByText("No file chosen")).toHaveCount(0);
    for (const state of [
      "Static image",
      "Idle",
      "Thinking",
      "Working",
      "Speaking",
      "Listening",
    ])
      await expect(page.getByLabel(state, { exact: true })).toBeVisible();
    await page.getByLabel("Static image", { exact: true }).setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: avatarImage,
    });
    await expect(
      page.getByRole("img", { name: "Static image preview" }),
    ).toBeVisible();
    await page.getByLabel("Listening", { exact: true }).setInputFiles({
      name: "listening.webm",
      mimeType: "video/webm",
      buffer: avatarClip,
    });
    await expect(
      page.locator("video[aria-label='Listening preview']"),
    ).toBeVisible();
    await expect(page.getByText("listening.webm")).toBeVisible();
    const listeningClip = page.locator("video[aria-label='Listening preview']");
    const isPaused = () =>
      listeningClip.evaluate((video: HTMLVideoElement) => video.paused);
    await page.getByRole("button", { name: "Play Listening clip" }).click();
    // The preview loops, so the short fixture is still playing here.
    await expect.poll(isPaused).toBe(false);
    await page.getByRole("button", { name: "Pause Listening clip" }).click();
    await expect.poll(isPaused).toBe(true);
    await expect(
      page.getByRole("button", { name: "Play Listening clip" }),
    ).toBeVisible();
    await expect(page.getByText("avatar.png")).toBeVisible();
    await capture("04e-avatar-chosen", app);
    await next.click();
    const runtime = page.getByRole("combobox", {
      name: "Runtime",
      exact: true,
    });
    await expect(runtime).toHaveText("Codex");
    await expect(runtime).toHaveAttribute("data-size", "sm");
    await runtime.click();
    await expect(page.getByRole("option", { name: "Claude Code" })).toHaveCount(
      0,
    );
    // An open select adds no scroll-lock <style>. Radix Select's viewport
    // still renders its own scrollbar rule, which the CSP refuses.
    await expect(page.getByRole("listbox")).toBeVisible();
    expect(
      await page
        .locator("style")
        .evaluateAll((styles) => styles.map((style) => style.textContent)),
    ).toEqual([expect.stringContaining("[data-radix-select-viewport]")]);
    await page.keyboard.press("Escape");
    // Escape closed the list, not the dialog.
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(behind).toHaveAttribute("inert", "");
    await expect(
      page.getByRole("combobox", { name: "Model", exact: true }),
    ).toHaveText("Fixture live model");
    await expect(page.getByRole("combobox", { name: "Account" })).toHaveText(
      "Work",
    );
    await test.step("aligns the runtime labels and selectors in columns", async () => {
      const boxes = await Promise.all(
        ["Runtime", "Account", "Model", "Effort"].map((name) =>
          page.getByRole("combobox", { name, exact: true }).boundingBox(),
        ),
      );
      const [runtimeBox, accountBox, modelBox, effortBox] = boxes.map(
        (box) => box!,
      );
      expect(runtimeBox!.x).toBe(modelBox!.x);
      expect(accountBox!.x).toBe(effortBox!.x);
      expect(runtimeBox!.width).toBe(accountBox!.width);
      expect(runtimeBox!.y).toBe(accountBox!.y);
      expect(modelBox!.y).toBe(effortBox!.y);
    });
    await capture("04f-runtime", app);
    await next.click();
    await expect(
      page.getByRole("switch", { name: "Full access" }),
    ).not.toBeChecked();
    await page.getByRole("button", { name: "Add folder" }).click();
    const workspace = await realpath(join(directory, "workspace"));
    const permission = page.getByRole("combobox", {
      name: `Permission for ${workspace}`,
    });
    await expect(permission).toHaveText("Read only");
    await permission.click();
    await page.getByRole("option", { name: "Read & write" }).click();
    await expect(permission).toHaveText("Read & write");
    await capture("05-access", app);
    await next.click();
    await expect(page.getByText("Step 5 of 5")).toBeVisible();
    const personaPreview = page.getByRole("region", {
      name: "Persona preview",
    });
    await expect(personaPreview.locator("strong")).toHaveText("Work carefully");
    await expect(personaPreview.locator("h2")).toHaveText("Style");
    await expect(personaPreview.locator("li")).toHaveCount(2);
    await expect(page.getByText("Preset", { exact: true })).toHaveCount(0);
    // Saving never asks for a native confirmation.
    await expect(page.getByText("Native confirmation")).toHaveCount(0);
    await capture("06-review", app);
    cspErrors.length = 0;
    await captureSequence(
      "seq-morph-first-card",
      app,
      () => page.getByRole("button", { name: "Activate", exact: true }).click(),
      1000,
    );
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open Mira" })).toBeVisible();
    // The dialog lands in the new agent's card; focus moves to its Chat.
    const card = page
      .getByRole("main")
      .getByRole("region", { name: "Mira", exact: true });
    await expect(
      card.getByRole("button", { name: "Chat", exact: true }),
    ).toBeFocused();
    await card.getByRole("button", { name: "Chat", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "No messages yet" }),
    ).toBeVisible();
    const avatars = join(directory, "avatars");
    const agentIds = await readdir(avatars);
    expect(agentIds).toHaveLength(1);
    expect(
      await readFile(join(avatars, agentIds[0] ?? "", "listening.webm")),
    ).toEqual(avatarClip);
    expect(
      await readFile(join(avatars, agentIds[0] ?? "", "static.png")),
    ).toEqual(avatarImage);
    const chat = page.getByRole("region", { name: "Conversation with Mira" });
    const divider = page.getByRole("separator", { name: "Resize chat panel" });
    await test.step("shows the headerless right-hand chat and its empty state", async () => {
      await expect(
        chat.getByRole("heading", { name: "No messages yet" }),
      ).toBeVisible();
      await expect(
        chat.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await expect.poll(async () => (await chat.boundingBox())?.y).toBe(0);
      await expect(divider).toHaveAttribute("aria-valuenow", "512");
      expect(cspErrors).toEqual([]);
    });
    await capture("07-chat", app);
    await test.step("preserves a multiline draft when chat execution is blocked", async () => {
      const composer = chat.getByRole("textbox", { name: "Message Mira" });
      await composer.fill("Hello");
      await composer.press("Shift+Enter");
      await composer.press("a");
      await composer.press("Enter");
      await expect(chat.getByRole("alert")).toContainText(
        "Live chat isn't enabled yet",
      );
      await expect(composer).toHaveValue("Hello\na");
      await expect(
        chat.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
    });
    await test.step("resizes the panel by dragging its left border", async () => {
      const box = (await divider.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        box.x + box.width / 2 + 64,
        box.y + box.height / 2,
        { steps: 4 },
      );
      await page.mouse.up();
      await expect(divider).toHaveAttribute("aria-valuenow", "448");
    });
    await test.step("glides keyboard resizes, and snaps them once Reduce Motion is on", async () => {
      const between = (width: number) => width > 448.5 && width < 463.5;
      const widths = async (key: string) =>
        (await sampleFrames(page, () => divider.press(key))).map(
          ({ width }) => width,
        );
      expect((await widths("ArrowLeft")).some(between)).toBe(true);
      await expect(divider).toHaveAttribute("aria-valuenow", "464");
      // The panel is already on screen when the setting changes.
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect((await widths("ArrowRight")).filter(between)).toEqual([]);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect(divider).toHaveAttribute("aria-valuenow", "448");
    });
    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await captureSequence("seq-cards", app, () =>
      agents.getByRole("button", { name: "Agents", exact: true }).click(),
    );
    await expect(card).toBeVisible();
    await expect(card.locator('[data-slot="avatar-image"]')).toBeVisible();
    await expect(addAgent).toHaveCount(1);
    await test.step("centres two equal-height columns at 1200px with the sidebar open", async () => {
      await app!.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw new Error("Electron window missing");
        window.setContentSize(1200, window.getContentBounds().height);
      });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1200);
      await expect(
        sidebar.getByRole("button", { name: "Collapse sidebar" }),
      ).toBeVisible();
      // One agent and the add card: only two columns, so both stay centred.
      const grid = card.locator("..");
      await expect(grid).toHaveCSS(
        "grid-template-columns",
        /^[\d.]+px [\d.]+px$/,
      );
      await expect
        .poll(() =>
          grid.evaluate(
            (element) =>
              new Set(
                Array.from(
                  element.children,
                  (child) => child.getBoundingClientRect().height,
                ),
              ).size,
          ),
        )
        .toBe(1);
      await expectAgentsLayout(page.getByRole("main"));
      await capture("08a-agents-sidebar", app!);
    });
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.mouse.move(600, 400);
    await expect
      .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
      .toBe(48);
    await expectAgentsLayout(page.getByRole("main"));
    await expect(page.locator("style")).toHaveCount(0);
    await capture("08-agents", app);
    await test.step("opens the same chat and width from the Agents list", async () => {
      await card.getByRole("button", { name: "Chat", exact: true }).click();
      await expect(chat).toBeVisible();
      await expect(divider).toHaveAttribute("aria-valuenow", "448");
    });
    await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
    await agents.getByRole("button", { name: "Agents", exact: true }).click();
    cspErrors.length = 0;
    const editDialog = page.getByRole("dialog", { name: /^Edit / });
    const section = (name: string) =>
      editDialog
        .getByRole("navigation", { name: "Agent settings" })
        .getByRole("button", { name, exact: true });
    const save = editDialog.getByRole("button", {
      name: "Save changes",
      exact: true,
    });
    await test.step("morphs a card into the edit dialog and back", async () => {
      await captureSequence(
        "seq-morph-edit-open",
        app!,
        () => card.getByRole("button", { name: "Edit", exact: true }).click(),
        600,
      );
      await expect(editDialog).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Agents", level: 1 }),
      ).toBeAttached();
      await captureSequence(
        "seq-morph-edit-cancel",
        app!,
        () => editDialog.getByRole("button", { name: "Cancel" }).click(),
        600,
      );
      await expect(editDialog).toHaveCount(0);
      await expect(
        card.getByRole("button", { name: "Edit", exact: true }),
      ).toBeFocused();
    });
    await card.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(editDialog).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Name", exact: true }),
    ).toHaveValue("Mira");
    await expect(customColour).toContainText("#abcdef");
    await expect(persona.locator("strong")).toHaveText("Work carefully");
    await test.step("opens the sections freely, like tabs", async () => {
      await expect(
        page.getByRole("dialog", { name: "Edit Mira", exact: true }),
      ).toBeVisible();
      await expect(editDialog.getByText(/Step \d of 5/)).toHaveCount(0);
      await expect(
        editDialog.getByRole("button", { name: "Continue" }),
      ).toHaveCount(0);
      await expect(
        editDialog.getByRole("button", { name: "Back" }),
      ).toHaveCount(0);
      await expect(section("Identity")).toHaveAttribute("aria-current", "true");
      await expect(section("Review")).toHaveCount(0);
      // Nothing changed yet, so there is nothing to save.
      await expect(save).toBeDisabled();
    });
    await capture("09-edit-identity", app);
    await customColour.click();
    await expect(hexColour).toHaveValue("#abcdef");
    await hexColour.fill("#13579b");
    await page.keyboard.press("Escape");
    await expect(save).toBeEnabled();
    // Straight to Summary and back to Avatar: any order, no steps.
    await section("Summary").click();
    await expect(section("Summary")).toHaveAttribute("aria-current", "true");
    await expect(section("Summary")).toBeFocused();
    await expect(page.getByText("#13579b", { exact: false })).toBeVisible();
    await expect(
      page.locator('[aria-label="Persona preview"] strong'),
    ).toHaveText("Work carefully");
    await capture("09c-edit-summary", app);
    await section("Avatar").click();
    await expect(
      page.getByRole("img", { name: "Static image preview" }),
    ).toBeVisible();
    await expect(page.getByText("Saved image")).toBeVisible();
    await capture("09b-edit-avatar", app);
    await section("Access").click();
    await expect(permission).toHaveText("Read & write");
    await test.step("opens the first section to fix when saving", async () => {
      await section("Identity").click();
      const nameField = page.getByRole("textbox", {
        name: "Name",
        exact: true,
      });
      await nameField.fill("");
      await section("Runtime").click();
      await save.click();
      const identity = editDialog.getByRole("button", {
        name: "Identity (needs attention)",
      });
      await expect(identity).toHaveAttribute("aria-current", "true");
      await expect(nameField).toBeFocused();
      await expect(editDialog.getByRole("alert")).toHaveText(
        "Enter a name for your agent.",
      );
      // Above the tall persona editor, not hidden below it.
      await expect(editDialog.getByRole("alert")).toBeInViewport();
      await capture("09e-edit-invalid", app!);
      await nameField.fill("Mira");
      await expect(editDialog.getByRole("alert")).toHaveCount(0);
      await expect(section("Identity")).toBeVisible();
    });
    await test.step("still asks before discarding edits", async () => {
      await page.keyboard.press("Escape");
      const discard = page.getByRole("alertdialog", {
        name: "Discard unsaved changes?",
      });
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Keep editing" }).click();
      await expect(discard).toHaveCount(0);
      await expect(editDialog).toBeVisible();
    });
    await captureSequence("seq-morph-edit-save", app, () => save.click(), 1000);
    await expect(editDialog).toHaveCount(0);
    await expect(card.locator('[data-slot="avatar-image"]')).toBeVisible();
    expect(await readdir(avatars)).toHaveLength(2);
    expect(cspErrors).toEqual([]);
    await test.step("changes only the runtime effort in one section", async () => {
      const effortBadge = card.getByText(/ effort$/);
      await expect(effortBadge).toHaveText("Medium effort");
      await card.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(editDialog).toBeVisible();
      await section("Runtime").click();
      const effort = page.getByRole("combobox", {
        name: "Effort",
        exact: true,
      });
      await expect(effort).toHaveText("Medium");
      await effort.click();
      await page.getByRole("option", { name: "High" }).click();
      await expect(effort).toHaveText("High");
      // The open select's viewport rule (see the Model select above) is the
      // only CSP report expected here: that rule's hash, nothing else.
      for (const report of cspErrors)
        expect(report).toContain(
          "sha256-441zG27rExd4/il+NvIqyL8zFx5XmyNQtE381kSkUJk=",
        );
      cspErrors.length = 0;
      await capture("09f-edit-runtime", app!);
      // A failed save keeps the dialog open and puts focus back.
      await app!.evaluate(({ ipcMain }) => {
        type Handler = (...args: unknown[]) => unknown;
        const handlers = (
          ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
        )._invokeHandlers;
        const original = handlers.get("shell:activate")!;
        handlers.set("shell:activate", async () => {
          handlers.set("shell:activate", original);
          return { error: "Fixture save failure." };
        });
      });
      await section("Identity").click();
      const nameField = page.getByRole("textbox", {
        name: "Name",
        exact: true,
      });
      await nameField.focus();
      await page.keyboard.press("Enter");
      await expect(editDialog.getByRole("alert")).toHaveText(
        "Fixture save failure.",
      );
      await expect(nameField).toBeFocused();
      // Hold the save in the main process: meanwhile the sections are out of
      // reach, so nothing typed during the save is lost.
      await app!.evaluate(({ ipcMain }) => {
        type Handler = (...args: unknown[]) => unknown;
        const handlers = (
          ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
        )._invokeHandlers;
        const original = handlers.get("shell:activate")!;
        let release = () => {};
        const held = new Promise<void>((done) => (release = done));
        handlers.set("shell:activate", async (...args) => {
          await held;
          return original(...args);
        });
        (globalThis as { releaseSave?: () => void }).releaseSave = () => {
          handlers.set("shell:activate", original);
          release();
        };
      });
      await save.click();
      await expect(
        editDialog.getByRole("button", { name: "Saving…" }),
      ).toBeDisabled();
      await expect(editDialog.locator(".wizard-body")).toHaveAttribute(
        "inert",
        "",
      );
      await app!.evaluate(() =>
        (globalThis as { releaseSave?: () => void }).releaseSave?.(),
      );
      await expect(editDialog).toHaveCount(0);
      await expect(effortBadge).toHaveText("High effort");
    });
    await test.step("creates and chats with several agents", async () => {
      const cards = page.getByRole("main").getByRole("region", { name: /./ });
      async function create(
        name: string,
        sequence?: string,
        fullAccess = false,
      ) {
        await addAgent.click();
        await expect(dialog).toBeVisible();
        await page
          .getByRole("textbox", { name: "Name", exact: true })
          .fill(name);
        for (const step of ["Avatar", "Runtime", "Access", "Review"]) {
          await next.click();
          await expect(
            dialog.getByRole("listitem").filter({ hasText: step }),
          ).toHaveAttribute("aria-current", "step");
          if (step === "Access" && fullAccess)
            await page.getByRole("switch", { name: "Full access" }).click();
        }
        await expect(page.getByText("Native confirmation")).toHaveCount(0);
        const activate = page.getByRole("button", {
          name: "Activate",
          exact: true,
        });
        if (sequence) {
          await capture(`${sequence}-before`, app!);
          await captureSequence(sequence, app!, () => activate.click(), 1000);
        } else await activate.click();
        await expect(dialog).toHaveCount(0);
        await expect(
          page
            .getByRole("main")
            .getByRole("region", { name, exact: true })
            .getByRole("button", { name: "Chat", exact: true }),
        ).toBeFocused();
      }
      // Full access saves directly too, without a prompt.
      await create("Atlas", undefined, true);
      // Two agents already: the dialog lands in the third card's place.
      await create("Nova", "seq-morph-new-card");
      await expect(cards).toHaveCount(3);
      await expect(cards).toHaveText([/Mira/, /Atlas/, /Nova/]);
      await capture("09d-agents-3-real", app!);
      for (const name of ["Mira", "Atlas", "Nova"])
        await expect(
          sidebar.getByRole("button", { name: `Open ${name}` }),
        ).toBeVisible();
      await page
        .getByRole("main")
        .getByRole("region", { name: "Atlas", exact: true })
        .getByRole("button", { name: "Chat", exact: true })
        .click();
      const atlas = page.getByRole("region", {
        name: "Conversation with Atlas",
      });
      await expect(
        atlas.getByRole("heading", { name: "No messages yet" }),
      ).toBeVisible();
      await expect(
        atlas.getByRole("textbox", { name: "Message Atlas" }),
      ).toHaveValue("");
      await sidebar.getByRole("button", { name: "Open Mira" }).click();
      await expect(chat).toBeVisible();
      await expect(atlas).toHaveCount(0);
      await agents.getByRole("button", { name: "Agents", exact: true }).click();
      await expect(cards).toHaveCount(3);
    });
    await test.step("only fades the dialog in with Reduce Motion", async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.evaluate(() => {
        const samples: { opacity: number; transform: string }[] = [];
        (window as unknown as { dialogSamples: typeof samples }).dialogSamples =
          samples;
        const start = performance.now();
        const tick = () => {
          const panel = document.querySelector<HTMLElement>('[role="dialog"]');
          if (panel) {
            const style = getComputedStyle(panel);
            samples.push({
              opacity: Number(style.opacity),
              transform: style.transform,
            });
          }
          if (performance.now() - start < 600) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page
        .getByRole("main")
        .getByRole("region", { name: "Nova", exact: true })
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      await expect(editDialog).toBeVisible();
      await page.waitForTimeout(700);
      const samples = await page.evaluate(
        () =>
          (
            window as unknown as {
              dialogSamples: { opacity: number; transform: string }[];
            }
          ).dialogSamples,
      );
      expect(
        samples.some(({ opacity }) => opacity > 0.05 && opacity < 0.95),
      ).toBe(true);
      expect(samples.filter(({ transform }) => transform !== "none")).toEqual(
        [],
      );
      await page.keyboard.press("Escape");
      await expect(editDialog).toHaveCount(0);
      await page.emulateMedia({ reducedMotion: "no-preference" });
    });
    expect(cspErrors).toEqual([]);
    await expect(page.locator("style")).toHaveCount(0);
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expectBackground(app);
    // Atlas gets a saved chat (live chat is off in this fixture) and a home
    // folder, which deleting it later must remove.
    const atlasId = (
      await page.evaluate(() =>
        (window as unknown as { shell: Shell }).shell.agents(),
      )
    ).find(({ name }) => name === "Atlas")!.id;
    await app.close();
    const database = new DatabaseSync(join(directory, "agentos.db"));
    try {
      database.prepare(insertTurnSql).run(
        crypto.randomUUID(),
        atlasId,
        JSON.stringify({
          turnId: crypto.randomUUID(),
          prompt: "Remember this",
          text: "Noted",
          sentAt: 1,
          repliedAt: 2,
          activities: [],
        }),
        seedChat(database, atlasId),
      );
      database
        .prepare(
          "INSERT INTO runtime_chat_sessions (chat_id, agent_id, binding, session_id) VALUES (?, ?, ?, ?)",
        )
        .run(
          seedChat(database, atlasId),
          atlasId,
          "binding",
          crypto.randomUUID(),
        );
    } finally {
      database.close();
    }
    const atlasHome = join(directory, "agent-workspaces", atlasId);
    await mkdir(atlasHome, { recursive: true });
    await writeFile(join(atlasHome, "notes.md"), "Atlas notes");
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expectBackground(app);
    await expect(
      reopened.getByRole("button", { name: "Expand sidebar" }),
    ).toBeVisible();
    await reopened.getByRole("button", { name: "Open Mira" }).click();
    await test.step("restores the resized width after restart from the sidebar", async () => {
      await expect(
        reopened.getByRole("region", { name: "Conversation with Mira" }),
      ).toBeVisible();
      await expect(
        reopened.getByRole("separator", { name: "Resize chat panel" }),
      ).toHaveAttribute("aria-valuenow", "448");
    });
    await expect(
      reopened.getByRole("heading", { name: "No messages yet" }),
    ).toBeVisible();
    await test.step("lays out 3 and 5 agent cards", async () => {
      // Exact card counts come from a test-only stub of the agents list; the
      // first real agent stays first.
      const [real] = await reopened.evaluate(() =>
        (window as unknown as { shell: Shell }).shell.agents(),
      );
      async function showAgents(names: string[]) {
        const palette = ["Violet", "Amber", "Teal", "#e5484d"];
        const extra = names.map((name, index) => ({
          ...real!,
          id: crypto.randomUUID(),
          name,
          color: palette[index % palette.length],
          staticAvatar: false,
          effort: index % 2 ? "high" : real!.effort,
        }));
        await app!.evaluate(
          ({ ipcMain }, agents) => {
            ipcMain.removeHandler("shell:agents");
            ipcMain.handle("shell:agents", () => agents);
          },
          [real!, ...extra],
        );
        await reopened.reload();
        await openAgents(reopened);
        await expect(
          reopened.getByRole("button", { name: "Add agent" }),
        ).toBeVisible();
      }
      const cards = reopened
        .getByRole("main")
        .getByRole("region", { name: /./ });
      await showAgents(["Atlas", "Nova"]);
      await expect(cards).toHaveCount(3);
      await expectAgentsLayout(reopened.getByRole("main"));
      await capture("10-agents-3", app!);
      const widths = await cards.evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().width),
      );
      for (const width of widths) {
        expect(width).toBeGreaterThanOrEqual(200);
        expect(width).toBeLessThanOrEqual(256);
      }
      await showAgents([
        "Atlas",
        "Nova",
        "Orion",
        "Juniper with a very long agent name",
      ]);
      await expect(cards).toHaveCount(5);
      await expectAgentsLayout(reopened.getByRole("main"));
      await capture("11-agents-5", app!);
      await test.step("keeps the badge clear of the avatar at the narrowest four columns", async () => {
        async function resize(width: number) {
          await app!.evaluate(({ BrowserWindow }, width) => {
            const window = BrowserWindow.getAllWindows()[0];
            if (!window) throw new Error("Electron window missing");
            window.setContentSize(width, window.getContentBounds().height);
          }, width);
          await expect
            .poll(() => reopened.evaluate(() => innerWidth))
            .toBe(width);
        }
        // Rail and padding leave just over 55rem for the grid.
        await resize(980);
        await expect(cards.first().locator("..")).toHaveCSS(
          "grid-template-columns",
          /^(?:[\d.]+px ){3}[\d.]+px$/,
        );
        await expectAgentsLayout(reopened.getByRole("main"));
        await capture("11b-agents-5-narrow", app!);
        // Opening the sidebar here drops a column: the cards glide over.
        const rail = reopened.getByRole("complementary", {
          name: "AgentOS sidebar",
        });
        await captureSequence("seq-cards-glide", app!, () =>
          rail.getByRole("button", { name: "Expand sidebar" }).click(),
        );
        await expect(cards.first().locator("..")).toHaveCSS(
          "grid-template-columns",
          /^(?:[\d.]+px ){2}[\d.]+px$/,
        );
        await expectAgentsLayout(reopened.getByRole("main"));
        await rail.getByRole("button", { name: "Collapse sidebar" }).click();
        await expect
          .poll(async () => Math.round((await rail.boundingBox())?.width ?? 0))
          .toBe(48);
        await resize(1200);
      });
      await reopened
        .getByRole("complementary", { name: "AgentOS sidebar" })
        .getByRole("button", { name: "Expand sidebar" })
        .click();
      await reopened.mouse.move(1000, 700);
      await expect
        .poll(async () =>
          Math.round(
            (
              await reopened
                .getByRole("complementary", { name: "AgentOS sidebar" })
                .boundingBox()
            )?.width ?? 0,
          ),
        )
        .toBe(256);
      await expect.poll(() => reopened.evaluate(() => innerWidth)).toBe(1200);
      await expect(cards.first().locator("..")).toHaveCSS(
        "grid-template-columns",
        /^(?:[\d.]+px ){3}[\d.]+px$/,
      );
      await expectAgentsLayout(reopened.getByRole("main"));
      await capture("12-agents-5-sidebar", app!);
      await showAgents(["Atlas", "Nova"]);
      await expect(cards).toHaveCount(3);
      await expectAgentsLayout(reopened.getByRole("main"));
      await capture("13-agents-3-sidebar", app!);
    });
    await test.step("deletes agents from the card menu and the edit dialog", async () => {
      // A fresh start: the real agents list again.
      await app!.close();
      app = await launch(directory);
      const view = await app.firstWindow();
      await openAgents(view);
      view.on("console", (message) => {
        if (
          message.type() === "error" &&
          /content.security.policy/i.test(message.text())
        )
          cspErrors.push(message.text());
      });
      await view.emulateMedia({ reducedMotion: "no-preference" });
      const history = (id: string) =>
        view.evaluate(async (id) => {
          const { shell } = window as unknown as { shell: Shell };
          const chats = await shell.work({ kind: "chats", agentId: id });
          // A deleted agent has no chats left; any other failure is one.
          if (!chats.ok) {
            if (chats.error === "Agent not found.") return [];
            throw new Error(chats.error);
          }
          const chatId = chats.value[0]?.id;
          return chatId ? (await shell.chatHistory(id, chatId)).turns : [];
        }, id);
      const main = view.getByRole("main");
      const cards = main.getByRole("region", { name: /./ });
      // Cards come in registry order (by ID), not creation order.
      await expect(cards).toHaveCount(3);
      expect(await history(atlasId)).toHaveLength(1);
      const atlas = main.getByRole("region", { name: "Atlas", exact: true });
      const menu = atlas.getByRole("button", { name: "Actions for Atlas" });
      await menu.click();
      await view.getByRole("menuitem", { name: "Delete" }).click();
      const confirm = view.getByRole("alertdialog", { name: "Delete Atlas?" });
      await expect(confirm).toHaveAccessibleDescription(
        "This removes its chat history and moves its home folder to the Trash. Folders you granted it are not touched.",
      );
      await expect(
        confirm.getByRole("button", { name: "Cancel" }),
      ).toBeFocused();
      await expect(
        view.locator('[data-slot="sidebar-wrapper"]'),
      ).toHaveAttribute("inert", "");
      await capture("14-delete-confirm", app);
      // Escape cancels: nothing is deleted and focus goes back to the menu.
      await view.keyboard.press("Escape");
      await expect(confirm).toHaveCount(0);
      await expect(menu).toBeFocused();
      await expect(cards).toHaveCount(3);
      await menu.click();
      await view.getByRole("menuitem", { name: "Delete" }).click();
      await captureSequence(
        "seq-delete-card",
        app,
        () => confirm.getByRole("button", { name: "Delete" }).click(),
        600,
      );
      await expect(atlas).toHaveCount(0);
      await expect(cards).toHaveCount(2);
      await expect(
        view.getByRole("button", { name: "Open Atlas" }),
      ).toHaveCount(0);
      // The home folder went to the (fixture) Trash; granted folders stay.
      await expect(readFile(join(atlasHome, "notes.md"))).rejects.toThrow();
      expect(
        await readFile(join(directory, "trash", atlasId, "notes.md"), "utf8"),
      ).toBe("Atlas notes");
      await realpath(join(directory, "workspace"));
      expect(await history(atlasId)).toEqual([]);

      const nova = main.getByRole("region", { name: "Nova", exact: true });
      const novaId = await nova.getAttribute("data-agent-id");
      await nova.getByRole("button", { name: "Edit", exact: true }).click();
      const edit = view.getByRole("dialog", { name: "Edit Nova" });
      await expect(edit).toBeVisible();
      await edit.getByRole("button", { name: "Delete agent" }).click();
      const confirmNova = view.getByRole("alertdialog", {
        name: "Delete Nova?",
      });
      // The edit dialog behind the confirmation is out of reach.
      await expect(edit.locator("..")).toHaveAttribute("inert", "");
      await confirmNova.getByRole("button", { name: "Cancel" }).click();
      await expect(confirmNova).toHaveCount(0);
      await expect(
        edit.getByRole("button", { name: "Delete agent" }),
      ).toBeFocused();
      await edit.getByRole("button", { name: "Delete agent" }).click();
      await captureSequence(
        "seq-delete-dialog",
        app,
        () => confirmNova.getByRole("button", { name: "Delete" }).click(),
        900,
      );
      await expect(edit).toHaveCount(0);
      await expect(nova).toHaveCount(0);
      await expect(cards).toHaveText([/Mira/]);
      // Focus moves to the neighbouring card.
      await expect(
        main
          .getByRole("region", { name: "Mira", exact: true })
          .getByRole("button", { name: "Chat", exact: true }),
      ).toBeFocused();
      expect(cspErrors).toEqual([]);
      await expect(view.locator("style")).toHaveCount(0);
      await capture("15-deleted", app);

      // After a restart the agents and their chats are gone for good.
      await app.close();
      const database = new DatabaseSync(join(directory, "agentos.db"));
      try {
        for (const table of [
          "agents",
          "runtime_chat_turns",
          "runtime_chat_sessions",
        ])
          expect(
            database
              .prepare(
                `SELECT count(*) AS total FROM ${table} WHERE ${table === "agents" ? "id" : "agent_id"} IN (?, ?)`,
              )
              .get(atlasId, novaId),
          ).toEqual({ total: 0 });
        expect(
          database
            .prepare(
              "SELECT count(*) AS total FROM agent_revisions WHERE agent_id IN (?, ?)",
            )
            .get(atlasId, novaId),
        ).toEqual({ total: 0 });
      } finally {
        database.close();
      }
      app = await launch(directory);
      const restarted = await app.firstWindow();
      await expect(
        restarted.getByRole("button", { name: "Open Mira" }),
      ).toBeVisible();
      await expect(
        restarted.getByRole("button", { name: /^Open (Atlas|Nova)$/ }),
      ).toHaveCount(0);
      expect(
        await restarted.evaluate(
          (id) =>
            (window as unknown as { shell: Shell }).shell.work({
              kind: "chats",
              agentId: id,
            }),
          atlasId,
        ),
      ).toEqual({ ok: false, error: "Agent not found." });
    });
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
