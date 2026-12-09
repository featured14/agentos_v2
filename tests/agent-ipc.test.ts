import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, expect, it, vi } from "vitest";
import { installAgentIpc, shellAuthorization } from "../src/main/agent-ipc";
import { avatars } from "../src/main/avatars";
import type { Draft } from "../src/shared/draft";
import { channels, type Activation, type Folder } from "../src/shared/shell";

const { handlers, showOpenDialog } = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>
  >(),
  showOpenDialog: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: handlers.set.bind(handlers) },
  dialog: { showOpenDialog },
}));

const url = "file:///test/index.html";
const sender = { mainFrame: { url } };
const window = { webContents: sender } as unknown as BrowserWindow;
const event = {
  sender,
  senderFrame: sender.mainFrame,
} as unknown as IpcMainInvokeEvent;

function setup(clips = avatars(tmpdir())) {
  const registry = {
    create: vi.fn<Parameters<typeof installAgentIpc>[2]["create"]>(),
    get: vi
      .fn<Parameters<typeof installAgentIpc>[2]["get"]>()
      .mockResolvedValue(null),
    list: vi
      .fn<Parameters<typeof installAgentIpc>[2]["list"]>()
      .mockResolvedValue([]),
    activate: vi.fn<Parameters<typeof installAgentIpc>[2]["activate"]>(),
  };
  const confirmation = {
    available: () => true,
    confirm: vi.fn().mockResolvedValue(undefined),
  };
  const ready = vi.fn().mockReturnValue(true);
  const eligible = vi.fn().mockResolvedValue(true);
  const binding = vi.fn().mockResolvedValue(true);
  installAgentIpc(
    window,
    shellAuthorization(window, url),
    registry,
    confirmation,
    ready,
    {
      eligible,
      withBinding: async (_choice, run) =>
        (await binding()) ? run() : undefined,
    },
    clips,
  );

  const draft: Draft = {
    revisionId: randomUUID(),
    accountId: randomUUID(),
    name: "Mira",
    preset: "personal",
    color: "Teal",
    persona: "",
    runtime: "claude",
    model: "sonnet",
    effort: "medium",
    fullAccess: false,
    folders: [],
  };
  const activate = async (patch: Partial<Draft> = {}) =>
    (await handlers.get(channels.activate)?.(event, {
      ...draft,
      ...patch,
    })) as Activation;

  function recordSaved(enabled: boolean) {
    const input = registry.create.mock.calls[0]?.[0];
    if (!input) throw new Error("No saved revision");
    registry.get.mockResolvedValue({
      agent: {
        id: input.agentId,
        enabled,
        activeRevisionId: enabled ? input.revisionId : null,
      },
      revision: {
        id: input.revisionId,
        agentId: input.agentId,
        definition: input.definition,
        author: input.author,
        reason: input.reason,
        schemaVersion: 1,
        createdAt: new Date().toISOString(),
      },
    });
  }
  return {
    registry,
    confirmation,
    ready,
    eligible,
    binding,
    draft,
    activate,
    recordSaved,
  };
}

beforeEach(() => {
  handlers.clear();
  showOpenDialog.mockReset();
});

it("does not save or activate when Touch ID is refused", async () => {
  const { activate, registry, confirmation } = setup();
  confirmation.confirm.mockRejectedValueOnce(new Error("denied"));
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("denied"),
  });
  expect(registry.create).not.toHaveBeenCalled();
  expect(registry.activate).not.toHaveBeenCalled();
});

it("only grants folders issued by the picker", async () => {
  const { activate, registry, confirmation } = setup();
  expect(
    await activate({ folders: [{ id: randomUUID(), mode: "write" }] }),
  ).toMatchObject({
    error: expect.stringContaining("folder picker"),
  });
  expect(confirmation.confirm).not.toHaveBeenCalled();
  expect(registry.create).not.toHaveBeenCalled();

  const path = await realpath(tmpdir());
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] });
  const picked = (await handlers.get(channels.folder)?.(event)) as Folder;
  expect(picked.path).toBe(path);
  expect(
    await activate({ folders: [{ id: picked.id, mode: "write" }] }),
  ).toHaveProperty("agent");
  expect(registry.create).toHaveBeenCalledWith(
    expect.objectContaining({
      definition: expect.objectContaining({
        config: expect.objectContaining({ folders: [{ path, mode: "write" }] }),
      }),
    }),
  );
});

it("refuses new activation or a saved retry when another agent is active", async () => {
  const { activate, registry, confirmation, recordSaved } = setup();
  registry.activate.mockRejectedValueOnce(new Error("write failed"));
  await activate();
  recordSaved(false);
  registry.list.mockResolvedValue([
    { id: randomUUID(), enabled: true, activeRevisionId: randomUUID() },
  ]);
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("one active"),
  });
  registry.get.mockResolvedValue(null);
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("one active"),
  });
  expect(confirmation.confirm).toHaveBeenCalledTimes(1);
  expect(registry.create).toHaveBeenCalledTimes(1);
  expect(registry.activate).toHaveBeenCalledTimes(1);
});

it("rechecks readiness after Touch ID", async () => {
  const { activate, registry, confirmation, ready } = setup();
  confirmation.confirm.mockImplementation(async () => {
    ready.mockReturnValue(false);
  });
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("readiness changed"),
  });
  expect(registry.create).not.toHaveBeenCalled();
  expect(registry.activate).not.toHaveBeenCalled();
});

it("refuses wrong argument counts, senders, and frames", async () => {
  const { draft, registry } = setup();
  const handler = handlers.get(channels.activate);
  expect(handler).toBeDefined();
  await expect(handler?.(event, draft, draft)).rejects.toThrow("Unauthorized");
  await expect(
    handler?.({ ...event, sender: {} as IpcMainInvokeEvent["sender"] }, draft),
  ).rejects.toThrow("Unauthorized");
  await expect(
    handler?.({ ...event, senderFrame: null }, draft),
  ).rejects.toThrow("Unauthorized");
  expect(registry.get).not.toHaveBeenCalled();
});

it("retries the saved revision without duplicating it or reactivating a confirmed success", async () => {
  const { activate, registry, confirmation, draft, recordSaved } = setup();
  registry.activate.mockRejectedValueOnce(new Error("write failed"));
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("revision was saved"),
  });
  recordSaved(false);
  expect(await activate()).toMatchObject({
    agent: { id: draft.revisionId, name: "Mira" },
  });
  recordSaved(true);
  expect(await activate()).toMatchObject({
    agent: { id: draft.revisionId, name: "Mira" },
  });
  expect(registry.create).toHaveBeenCalledTimes(1);
  expect(registry.activate).toHaveBeenCalledTimes(2);
  expect(confirmation.confirm).toHaveBeenCalledTimes(2);
});

it("refuses to activate a changed draft using an existing revision ID", async () => {
  const { activate, registry, confirmation, recordSaved } = setup();
  registry.activate.mockRejectedValueOnce(new Error("write failed"));
  await activate();
  recordSaved(false);
  expect(await activate({ fullAccess: true })).toMatchObject({
    error: expect.stringContaining("different settings"),
  });
  expect(registry.create).toHaveBeenCalledTimes(1);
  expect(registry.activate).toHaveBeenCalledTimes(1);
  expect(confirmation.confirm).toHaveBeenCalledTimes(1);
});

it("rejects direct activation without a verified account and model", async () => {
  const { activate, eligible, registry, confirmation } = setup();
  eligible.mockResolvedValue(false);
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("Connect a runtime account"),
  });
  expect(confirmation.confirm).not.toHaveBeenCalled();
  expect(registry.create).not.toHaveBeenCalled();
});

it("rejects activation if the account is lost during native confirmation", async () => {
  const { activate, binding, registry, confirmation } = setup();
  confirmation.confirm.mockImplementation(async () => {
    binding.mockResolvedValue(false);
  });
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("no longer available"),
  });
  expect(registry.create).not.toHaveBeenCalled();
});

it("copies avatar clips after creating the revision and clears staging only after successful activation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-activation-media-"));
  const clips = avatars(dir);
  const { activate, registry, draft, recordSaved } = setup(clips);
  const bytes = new TextEncoder().encode("0000ftypisom0000");
  const saved = join(dir, "avatars", draft.revisionId, "listening.mp4");
  try {
    const clip = await clips.stage({
      state: "listening",
      ext: "mp4",
      bytes: bytes.buffer,
    });
    const input = { avatars: { listening: clip } };
    registry.create.mockRejectedValueOnce(new Error("create failed"));
    expect(await activate(input)).toHaveProperty("error");
    await expect(stat(saved)).rejects.toMatchObject({ code: "ENOENT" });

    registry.activate.mockRejectedValueOnce(new Error("activation failed"));
    expect(await activate(input)).toMatchObject({
      error: expect.stringContaining("revision was saved"),
    });
    expect(await readFile(saved)).toEqual(Buffer.from(bytes));
    recordSaved(false);
    expect(await activate(input)).toHaveProperty("agent");
    const directory = (await readdir(dir)).find((name) =>
      name.startsWith("avatar-draft-"),
    );
    expect(await readdir(join(dir, directory ?? "missing"))).toEqual([]);

    recordSaved(true);
    expect(await activate(input)).toHaveProperty("agent");
    expect(registry.create).toHaveBeenCalledTimes(2);
    expect(registry.activate).toHaveBeenCalledTimes(2);
  } finally {
    await clips.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
