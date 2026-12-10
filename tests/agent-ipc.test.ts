import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAgentIpc, shellAuthorization } from "../src/main/agent-ipc";
import { avatars } from "../src/main/avatars";
import type { Draft } from "../src/shared/draft";
import {
  channels,
  type Activation,
  type AgentEdit,
  type Deletion,
  type Folder,
} from "../src/shared/shell";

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
    delete: vi
      .fn<Parameters<typeof installAgentIpc>[2]["delete"]>()
      .mockResolvedValue({ revisions: [], folders: [] }),
  };
  const release = vi.fn();
  const removal = {
    data: tmpdir(),
    hold: vi.fn(async () => release),
    trash: vi.fn(async () => undefined),
  };
  const ready = vi.fn().mockReturnValue(true);
  const eligible = vi.fn().mockResolvedValue(true);
  const binding = vi.fn().mockResolvedValue(true);
  installAgentIpc(
    window,
    shellAuthorization(window, url),
    registry,
    ready,
    {
      eligible,
      withBinding: async (_choice, run) =>
        (await binding()) ? run() : undefined,
    },
    clips,
    removal,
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
    removal,
    release,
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

it("saves Full access directly, for a new agent and an edit that turns it on", async () => {
  expect(await setup().activate({ fullAccess: true })).toHaveProperty("agent");
  const { activate, registry, draft, recordSaved } = setup();
  expect(await activate()).toHaveProperty("agent");
  recordSaved(true);
  const original = await registry.get(draft.revisionId);
  registry.get.mockImplementation(async (_id, revision) =>
    revision && revision !== draft.revisionId
      ? original && { ...original, revision: null }
      : original,
  );
  expect(
    await activate({
      revisionId: randomUUID(),
      fullAccess: true,
      edit: { agentId: draft.revisionId, baseRevisionId: draft.revisionId },
    }),
  ).toHaveProperty("agent");
  expect(registry.activate).toHaveBeenCalledTimes(2);
  expect(registry.create).toHaveBeenLastCalledWith(
    expect.objectContaining({
      agentId: draft.revisionId,
      definition: expect.objectContaining({
        config: expect.objectContaining({ fullAccess: true }),
      }),
    }),
  );
});

it("only grants folders issued by the picker", async () => {
  const { activate, registry } = setup();
  expect(
    await activate({ folders: [{ id: randomUUID(), mode: "write" }] }),
  ).toMatchObject({
    error: expect.stringContaining("folder picker"),
  });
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

it("activates another agent while one is already active", async () => {
  const { activate, registry, draft } = setup();
  const other = randomUUID();
  registry.list.mockResolvedValue([
    { id: other, enabled: true, activeRevisionId: randomUUID() },
  ]);
  const first = await activate();
  const second = await activate({ revisionId: randomUUID(), name: "Atlas" });
  expect(first).toMatchObject({ agent: { id: draft.revisionId } });
  expect(second).toMatchObject({ agent: { name: "Atlas" } });
  expect(second).not.toMatchObject({ agent: { id: draft.revisionId } });
  expect(registry.create).toHaveBeenCalledTimes(2);
  expect(registry.activate).toHaveBeenCalledTimes(2);
  expect(registry.activate.mock.calls.map(([id]) => id)).not.toContain(other);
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
  const { activate, registry, draft, recordSaved } = setup();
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
});

it("refuses to activate a changed draft using an existing revision ID", async () => {
  const { activate, registry, recordSaved } = setup();
  registry.activate.mockRejectedValueOnce(new Error("write failed"));
  await activate();
  recordSaved(false);
  expect(await activate({ fullAccess: true })).toMatchObject({
    error: expect.stringContaining("different settings"),
  });
  expect(registry.create).toHaveBeenCalledTimes(1);
  expect(registry.activate).toHaveBeenCalledTimes(1);
});

it("rejects direct activation without a verified account and model", async () => {
  const { activate, eligible, registry } = setup();
  eligible.mockResolvedValue(false);
  expect(await activate()).toMatchObject({
    error: expect.stringContaining("Connect a runtime account"),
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

it("prefills settings and saves an edit as a separate revision of the same agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-agent-edit-"));
  const clips = avatars(dir);
  const { activate, registry, draft, recordSaved } = setup(clips);
  const png = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIurEXAANnAegN//rlAAAAAElFTkSuQmCC",
      "base64",
    ),
  );
  const persona = "## Role\n\nWork **carefully**.";
  try {
    const stage = handlers.get(channels.avatarStage);
    expect(
      await stage?.(event, { state: "working", ext: "png", bytes: png.buffer }),
    ).toBeNull();
    expect(
      await stage?.(event, {
        state: "static",
        ext: "png",
        bytes: new ArrayBuffer(16),
      }),
    ).toBeNull();
    expect(
      await stage?.(event, {
        state: "static",
        ext: "png",
        bytes: new ArrayBuffer(20 * 1024 * 1024 + 1),
      }),
    ).toBeNull();
    const image = await stage?.(event, {
      state: "static",
      ext: "png",
      bytes: png.buffer,
    });
    expect(typeof image).toBe("string");
    const path = await realpath(dir);
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] });
    const picked = (await handlers.get(channels.folder)?.(event)) as Folder;
    expect(
      await activate({
        persona,
        avatars: { static: String(image) },
        folders: [{ id: picked.id, mode: "write" }],
      }),
    ).toHaveProperty("agent.staticAvatar", true);
    recordSaved(true);
    const original = await registry.get(draft.revisionId);
    registry.get.mockImplementation(async (_id, revision) =>
      revision && revision !== draft.revisionId
        ? original && { ...original, revision: null }
        : original,
    );
    const load = handlers.get(channels.agentEdit);
    const form = (await load?.(event, draft.revisionId)) as AgentEdit;
    expect(form).toMatchObject({
      draft: { name: "Mira", persona, avatars: { static: draft.revisionId } },
      folders: [{ path, mode: "write" }],
    });
    expect(
      await handlers.get(channels.avatarRead)?.(
        event,
        draft.revisionId,
        "static",
      ),
    ).toEqual({ ext: "png", bytes: png });
    const revisionId = randomUUID();
    expect(
      await activate({ ...form.draft, revisionId, name: "Edited" }),
    ).toMatchObject({
      agent: { id: draft.revisionId, name: "Edited", staticAvatar: true },
    });
    expect(registry.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId: draft.revisionId,
        revisionId,
        definition: expect.objectContaining({
          config: expect.objectContaining({
            persona,
            folders: [{ path, mode: "write" }],
          }),
        }),
      }),
    );
    expect(registry.activate).toHaveBeenLastCalledWith(
      draft.revisionId,
      revisionId,
      true,
    );
    for (const id of [draft.revisionId, revisionId])
      expect(await readFile(join(dir, "avatars", id, "static.png"))).toEqual(
        Buffer.from(png),
      );

    expect(
      await activate({
        ...form.draft,
        revisionId: randomUUID(),
        edit: { agentId: draft.revisionId, baseRevisionId: randomUUID() },
      }),
    ).toMatchObject({
      error: expect.stringContaining("active revision changed"),
    });
  } finally {
    await clips.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it("refuses agent deletion from other senders and with invalid IDs", async () => {
  const { registry, removal } = setup();
  const handler = handlers.get(channels.agentDelete);
  const id = randomUUID();
  await expect(handler?.(event, id, id)).rejects.toThrow("Unauthorized");
  await expect(
    handler?.({ ...event, sender: {} as IpcMainInvokeEvent["sender"] }, id),
  ).rejects.toThrow("Unauthorized");
  await expect(handler?.({ ...event, senderFrame: null }, id)).rejects.toThrow(
    "Unauthorized",
  );
  expect(await handler?.(event, "../../etc")).toHaveProperty("error");
  expect(await handler?.(event, id)).toMatchObject({
    error: expect.stringContaining("could not be found"),
  });
  expect(registry.delete).not.toHaveBeenCalled();
  expect(removal.hold).not.toHaveBeenCalled();
  expect(removal.trash).not.toHaveBeenCalled();
});

describe("agent deletion", () => {
  let data: string;
  beforeEach(async () => {
    data = await realpath(await mkdtemp(join(tmpdir(), "agentos-delete-")));
  });
  afterEach(() => rm(data, { recursive: true, force: true }));

  async function deletion(grants: (home: string) => string[], given = data) {
    const clips = avatars(data);
    const context = setup(clips);
    context.removal.data = given;
    const agentId = randomUUID();
    const otherId = randomUUID();
    const revisions = [randomUUID(), randomUUID()];
    const home = join(data, "agent-workspaces", agentId);
    const state = join(data, "runtime-turns", agentId, randomUUID());
    const [own = [], other = []] = [
      grants(home).slice(0, 1),
      grants(home).slice(1),
    ];
    for (const path of [home, state, ...own, ...other])
      await mkdir(path, { recursive: true });
    await writeFile(join(state, "auth.json"), "{}");
    await writeFile(join(home, "notes.md"), "kept in the Trash");
    for (const revision of [...revisions, "other-revision"]) {
      await mkdir(join(data, "avatars", revision), { recursive: true });
      await writeFile(join(data, "avatars", revision, "static.png"), "png");
    }
    const otherHome = join(data, "agent-workspaces", otherId);
    await mkdir(otherHome, { recursive: true });
    context.registry.list.mockResolvedValue([
      { id: agentId, enabled: true, activeRevisionId: revisions[1]! },
      { id: otherId, enabled: true, activeRevisionId: randomUUID() },
    ]);
    context.registry.get.mockImplementation(async (id) =>
      id === agentId || id === otherId
        ? ({
            agent: { id, enabled: true, activeRevisionId: null },
            revision: {
              definition: {
                name: "Agent",
                kind: "main",
                config: {
                  folders:
                    id === otherId
                      ? other.map((path) => ({ path, mode: "read" }))
                      : [],
                },
              },
            },
          } as unknown as Awaited<
            ReturnType<Parameters<typeof installAgentIpc>[2]["get"]>
          >)
        : null,
    );
    context.registry.delete.mockImplementation(async () => {
      expect(context.removal.hold).toHaveBeenCalledWith(agentId);
      return { revisions, folders: own };
    });
    const result = (await handlers.get(channels.agentDelete)?.(
      event,
      agentId,
    )) as Deletion;
    await clips.stop();
    return { ...context, result, agentId, home, state, own, other, otherHome };
  }

  it("deletes the records, avatars and runtime state, and trashes only the home folder", async () => {
    const project = join(data, "projects", "granted");
    const {
      result,
      registry,
      removal,
      release,
      agentId,
      home,
      state,
      otherHome,
    } = await deletion(() => [project]);
    expect(result).toEqual({ deleted: true });
    expect(registry.delete).toHaveBeenCalledWith(agentId);
    expect(release).toHaveBeenCalledTimes(1);
    expect(removal.trash).toHaveBeenCalledTimes(1);
    expect(removal.trash).toHaveBeenCalledWith(home);
    await expect(stat(join(state, "auth.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readdir(join(data, "avatars"))).toEqual(["other-revision"]);
    expect((await stat(project)).isDirectory()).toBe(true);
    expect((await stat(otherHome)).isDirectory()).toBe(true);
  });

  it("never trashes a folder that holds a granted folder", async () => {
    const { result, removal, own, other } = await deletion((home) => [
      join(home, "granted"),
      join(home, "shared"),
    ]);
    expect(result).toMatchObject({
      deleted: true,
      warning: expect.stringContaining("stays at"),
    });
    expect(removal.trash).not.toHaveBeenCalled();
    for (const path of [...own, ...other])
      expect((await stat(path)).isDirectory()).toBe(true);
  });

  it("resolves a symlinked data folder before checking granted folders", async () => {
    const link = join(data, "link");
    await symlink(data, link);
    const { result, removal, home, own } = await deletion(
      (home) => [join(home, "..", "..", "runtime-turns", basename(home))],
      link,
    );
    expect(result).toEqual({ deleted: true });
    expect(removal.trash).toHaveBeenCalledTimes(1);
    expect(removal.trash).toHaveBeenCalledWith(home);
    expect(await readdir(own[0]!)).not.toHaveLength(0);
  });

  it("still deletes the agent when the Trash step fails", async () => {
    const clips = avatars(data);
    const { activate, removal, registry, recordSaved } = setup(clips);
    removal.data = data;
    removal.trash.mockRejectedValueOnce(new Error("Trash unavailable"));
    const saved = await activate();
    expect(saved).toHaveProperty("agent");
    recordSaved(true);
    const id = (saved as { agent: { id: string } }).agent.id;
    await mkdir(join(data, "agent-workspaces", id), { recursive: true });
    expect(await handlers.get(channels.agentDelete)?.(event, id)).toMatchObject(
      {
        deleted: true,
        warning: expect.stringContaining("could not be moved to the Trash"),
      },
    );
    expect(registry.delete).toHaveBeenCalledWith(id);
    await clips.stop();
  });
});
