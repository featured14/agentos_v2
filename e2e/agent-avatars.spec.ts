import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { insertTurnSql, seedChat } from "./seed-chat";
import { deflateSync } from "node:zlib";
import type { Shell } from "../src/shared/shell";

const coverage = { tag: ["@renderer"] };

/** A square RGB PNG in two colours, so the screenshots show a real image. */
function portrait(top: number[], bottom: number[], size = 48) {
  const rows = Buffer.alloc(size * (1 + size * 3));
  for (let y = 0; y < size; y++) {
    const colour = y < size / 2 ? top : bottom;
    for (let x = 0; x < size; x++)
      rows.set(colour, y * (1 + size * 3) + 1 + x * 3);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function launch(directory: string) {
  return electron.launch({
    args: [resolve(".test-build/e2e.js"), "--agentos-e2e"],
    env: { ...process.env, AGENTOS_E2E_USER_DATA: directory },
  });
}

async function capture(app: ElectronApplication, info: TestInfo, name: string) {
  const png = Buffer.from(
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error("Electron window missing");
      await window.webContents.executeJavaScript(
        "new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 300))",
      );
      const shot = await window.webContents.capturePage();
      if (shot.isEmpty()) throw new Error("Background capture is empty");
      return [...shot.toPNG()];
    }),
  );
  const path = info.outputPath(`avatars-${name}.png`);
  await writeFile(path, png);
  await info.attach(name, { path, contentType: "image/png" });
  const artifacts = process.env.AGENTOS_E2E_ARTIFACT_DIR;
  const output =
    process.env.AGENTOS_SCREENSHOT_DIR ??
    (artifacts && join(artifacts, "screenshots"));
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, `avatars-${name}.png`), png);
  }
}

/** Mira and Ada with a saved avatar and Nico without one, through the app's
 *  own IPC. */
async function seed(page: Page, image: Buffer) {
  const shell = await page.evaluateHandle(
    () => (window as unknown as { shell: Shell }).shell,
  );
  return shell.evaluate(
    async (shell, bytes) => {
      await shell.runtimeAction({
        type: "add",
        runtime: "codex",
        label: "Work",
      });
      let accountId: string | undefined;
      for (let i = 0; i < 100 && !accountId; i++) {
        const state = await shell.runtimes();
        accountId = state.accounts.find(
          (account) => account.status === "connected",
        )?.id;
        if (!accountId) await new Promise((done) => setTimeout(done, 100));
      }
      if (!accountId) throw new Error("Fixture account did not connect");
      const agent = async (
        name: string,
        color: "Teal" | "Violet",
        avatar?: string,
      ) => {
        const result = await shell.activate({
          preset: "personal",
          color,
          persona: "",
          runtime: "codex",
          accountId: accountId!,
          model: "fixture-model",
          effort: "medium",
          fullAccess: false,
          name,
          revisionId: crypto.randomUUID(),
          folders: [],
          ...(avatar && { avatars: { static: avatar } }),
        });
        if ("error" in result) throw new Error(result.error);
        return result.agent.id;
      };
      const stage = async () => {
        const staged = await shell.avatarStage({
          state: "static",
          ext: "png",
          bytes: new Uint8Array(bytes).buffer,
        });
        if (!staged) throw new Error("Avatar not staged");
        return staged;
      };
      return {
        mira: await agent("Mira", "Teal", await stage()),
        nico: await agent("Nico", "Violet"),
        ada: await agent("Ada", "Teal", await stage()),
      };
    },
    [...image],
  );
}

/** One finished reply per agent: the fixture runtimes can't run live turns. */
function addReplies(directory: string, agents: Record<string, string>) {
  const registry = new DatabaseSync(join(directory, "agentos.db"));
  try {
    const sentAt = Date.UTC(2026, 11, 10, 16, 36);
    for (const [name, agentId] of Object.entries(agents)) {
      const turnId = randomUUID();
      registry.prepare(insertTurnSql).run(
        turnId,
        agentId,
        JSON.stringify({
          turnId,
          prompt: `Hello ${name}`,
          text: `Hello from ${name}.`,
          sentAt,
          repliedAt: sentAt + 1400,
          activities: [],
        }),
        seedChat(registry, agentId),
      );
    }
  } finally {
    registry.close();
  }
}

const image = (avatar: Locator) => avatar.locator('[data-slot="avatar-image"]');
const fallback = (avatar: Locator) =>
  avatar.locator('[data-slot="avatar-fallback"]');

async function expectImage(avatar: Locator, width = 48) {
  await expect(image(avatar)).toBeVisible();
  await expect(image(avatar)).toHaveJSProperty("complete", true);
  expect(
    await image(avatar).evaluate(
      (element: HTMLImageElement) => element.naturalWidth,
    ),
  ).toBe(width);
  await expect(image(avatar)).toHaveAttribute("src", /^blob:/);
  await expect(fallback(avatar)).toHaveCount(0);
}

async function expectInitial(avatar: Locator, letter: string, colour: string) {
  await expect(image(avatar)).toHaveCount(0);
  await expect(fallback(avatar)).toHaveText(letter);
  await expect(fallback(avatar)).toHaveCSS("background-color", colour);
}

const violet = "rgb(178, 153, 255)";

test(
  "agent avatars in the sidebar, the agent page and the chat",
  coverage,
  async ({}, info) => {
    test.setTimeout(120_000);
    const directory = await mkdtemp(join(tmpdir(), "agentos-avatars-"));
    let app: ElectronApplication | undefined;
    const cspErrors: string[] = [];
    try {
      app = await launch(directory);
      let page = await app.firstWindow();
      await expect(
        page.getByRole("heading", { name: "Connect a runtime first" }),
      ).toBeVisible();
      const ids = await seed(page, portrait([82, 216, 189], [30, 60, 90]));
      await app.close();
      addReplies(directory, { Mira: ids.mira, Nico: ids.nico });

      app = await launch(directory);
      page = await app.firstWindow();
      page.on("console", (message) => {
        if (/Content Security Policy/i.test(message.text()))
          cspErrors.push(message.text());
      });
      await page.mouse.move(600, 30);
      const sidebar = page.getByRole("complementary", {
        name: "AgentOS sidebar",
      });
      const openMira = sidebar.getByRole("button", { name: "Open Mira" });
      const openNico = sidebar.getByRole("button", { name: "Open Nico" });
      const avatarIn = (button: Locator) =>
        button.locator('[data-slot="avatar"]');

      await test.step("sidebar, expanded: small avatar beside the name", async () => {
        await expectImage(avatarIn(openMira));
        await expectInitial(avatarIn(openNico), "N", violet);
        await expect(openMira.getByText("Mira", { exact: true })).toBeVisible();
        await expect(openNico.getByText("Nico", { exact: true })).toBeVisible();
        for (const button of [openMira, openNico]) {
          const box = (await avatarIn(button).boundingBox())!;
          expect(box.width).toBe(20);
          expect(box.height).toBe(20);
        }
        await capture(app!, info, "01-sidebar-expanded");
      });

      const header = page
        .locator("header")
        .filter({ has: page.getByRole("heading", { level: 1 }) });
      const reply = (name: string) =>
        page.getByRole("article", { name: `Reply from ${name}` });

      await test.step("agent page and chat with an avatar", async () => {
        await openMira.click();
        await expect(openMira).toHaveAttribute("data-active", "true");
        await expect(
          header.getByRole("heading", { name: "Mira", level: 1 }),
        ).toBeVisible();
        await expectImage(avatarIn(header));
        await expect(reply("Mira")).toBeVisible();
        await expectImage(avatarIn(reply("Mira")));
        expect((await avatarIn(reply("Mira")).boundingBox())!.width).toBe(28);
        await capture(app!, info, "02-mira-page");
      });

      await test.step("agent page and chat without an avatar", async () => {
        await openNico.click();
        await expect(
          header.getByRole("heading", { name: "Nico", level: 1 }),
        ).toBeVisible();
        await expectInitial(avatarIn(header), "N", violet);
        await expect(reply("Nico")).toBeVisible();
        const robot = fallback(avatarIn(reply("Nico")));
        await expect(robot.locator("svg.lucide-bot")).toBeVisible();
        await expect(robot).toHaveCSS("color", violet);
        await expect(image(avatarIn(reply("Nico")))).toHaveCount(0);
        await capture(app!, info, "03-nico-page");
      });

      await test.step("sidebar, collapsed: only the avatar, name in the tooltip", async () => {
        await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
        await expect(sidebar).toHaveCSS("width", "48px");
        await expect(openMira.getByText("Mira", { exact: true })).toBeHidden();
        await expectImage(avatarIn(openMira));
        await expectInitial(avatarIn(openNico), "N", violet);
        // Centred in the rail, like the navigation icons.
        const box = (await avatarIn(openMira).boundingBox())!;
        expect(Math.abs(box.x + box.width / 2 - 24)).toBeLessThanOrEqual(1);
        // Nico's page is open: his item keeps the active styling.
        await expect(openNico).toHaveAttribute("data-active", "true");
        await openMira.hover();
        await expect(page.getByRole("tooltip")).toHaveText("Mira");
        await capture(app!, info, "04-sidebar-collapsed");
        await page.mouse.move(600, 30);
        await expect(page.getByRole("tooltip")).toHaveCount(0);
        await sidebar.getByRole("button", { name: "Expand sidebar" }).click();
      });

      await test.step("an empty chat shows the avatar too", async () => {
        const openAda = sidebar.getByRole("button", { name: "Open Ada" });
        await openAda.click();
        await expect(
          header.getByRole("heading", { name: "Ada", level: 1 }),
        ).toBeVisible();
        const empty = page
          .getByRole("heading", { name: "No messages yet" })
          .locator("..");
        await expect(empty).toBeVisible();
        await expectImage(avatarIn(empty));
        await capture(app!, info, "05-empty-chat");
      });

      /** Saves a new static image for the agent from its Edit dialog. */
      async function saveAvatar(name: string, buffer: Buffer) {
        await sidebar
          .getByRole("button", { name: "Agents", exact: true })
          .click();
        const card = page.getByRole("region", { name, exact: true });
        await card.getByRole("button", { name: "Edit", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: `Edit ${name}` });
        await dialog
          .getByRole("navigation", { name: "Agent settings" })
          .getByRole("button", { name: "Avatar", exact: true })
          .click();
        const remove = dialog.getByRole("button", {
          name: "Remove Static image",
        });
        await expect(
          dialog.getByText("Static image", { exact: true }),
        ).toBeVisible();
        if (await remove.isVisible()) await remove.click();
        await page.getByLabel("Static image", { exact: true }).setInputFiles({
          name: "portrait.png",
          mimeType: "image/png",
          buffer,
        });
        await expect(
          page.getByRole("img", { name: "Static image preview" }),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: "Save changes", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        return card;
      }

      await test.step("a first saved avatar shows everywhere at once", async () => {
        const card = await saveAvatar(
          "Nico",
          portrait([178, 153, 255], [240, 240, 240]),
        );
        await expectImage(avatarIn(openNico));
        await expectImage(card.locator('[data-slot="avatar"]'));
        await openNico.click();
        await expectImage(avatarIn(header));
        await expectImage(avatarIn(reply("Nico")));
        // Mira's image is untouched.
        await expectImage(avatarIn(openMira));
        await capture(app!, info, "06-nico-saved");
      });

      await test.step("a replaced avatar replaces the old one everywhere", async () => {
        const before = await image(avatarIn(openMira)).getAttribute("src");
        const card = await saveAvatar(
          "Mira",
          portrait([234, 188, 105], [30, 60, 90], 32),
        );
        await expectImage(avatarIn(openMira), 32);
        await expect(image(avatarIn(openMira))).not.toHaveAttribute(
          "src",
          before!,
        );
        await expectImage(card.locator('[data-slot="avatar"]'), 32);
        await openMira.click();
        await expectImage(avatarIn(header), 32);
        await expectImage(avatarIn(reply("Mira")), 32);
        await capture(app!, info, "07-mira-replaced");
      });
      expect(cspErrors).toEqual([]);
    } finally {
      await app?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
