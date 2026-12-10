import {
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import { z } from "zod";
import { avatarUpload, type Avatars } from "./avatars";
import type { Runtimes } from "../runtimes/module";
import { randomUUID } from "node:crypto";
import { lstat, realpath, rm, stat } from "node:fs/promises";
import { agentFolders, inside } from "../core/seatbelt";
import { isDeepStrictEqual } from "node:util";
import type { loadStorage } from "../storage/module";
import { avatarState, draft, type Draft } from "../shared/draft";
import {
  channels,
  type Activation,
  type AgentEdit,
  type ChatAgent,
  type Deletion,
  type Folder,
} from "../shared/shell";

export function shellAuthorization(window: BrowserWindow, url: string) {
  return (event: IpcMainInvokeEvent, args: unknown[], arity: number) => {
    if (
      args.length !== arity ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame?.url !== url
    )
      throw new Error("Unauthorized shell request");
  };
}

export function installAgentIpc(
  window: BrowserWindow,
  authorize: (
    event: IpcMainInvokeEvent,
    args: unknown[],
    arity: number,
  ) => void,
  registry: ReturnType<typeof loadStorage>["registry"],
  ready: () => boolean,
  runtimes: Pick<Runtimes, "eligible" | "withBinding">,
  clips: Avatars,
  removal: {
    /** The app data folder that holds agent homes and runtime state. */
    data: string;
    /** Stops the agent's running turn and refuses new ones until released. */
    hold(agentId: string): Promise<() => void>;
    removeMemory?(agentId: string): Promise<unknown>;
    /** Called after an agent was activated, to start its agent process. */
    activated?(agentId: string): void;
    /** Moves a folder to the macOS Trash. */
    trash(path: string): Promise<void>;
  },
) {
  const picked = new Map<string, string>();
  let editFolders: { revision: string; paths: Map<string, string> } | undefined;
  let picking = false;
  let activating = false;
  let uploading = false;
  let deleting = false;
  let completed: Draft | undefined;
  ipcMain.handle(channels.avatarStage, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const parsed = avatarUpload.safeParse(args[0]);
    if (!parsed.success || uploading || activating || !ready()) return null;
    uploading = true;
    try {
      return await clips.stage(parsed.data);
    } catch {
      return null;
    } finally {
      uploading = false;
    }
  });
  ipcMain.handle(channels.avatarDiscard, async (event, ...args: unknown[]) => {
    authorize(event, args, 1);
    const id = z.uuid().parse(args[0]);
    if (!activating) await clips.discard(id);
  });
  ipcMain.handle(
    channels.agents,
    async (event, ...args: unknown[]): Promise<ChatAgent[]> => {
      authorize(event, args, 0);
      const agents: ChatAgent[] = [];
      let after: string | undefined;
      while (true) {
        const page = await registry.list(after);
        for (const { id, enabled } of page) {
          if (!enabled) continue;
          const entry = await registry.get(id);
          const definition = entry?.revision?.definition;
          if (definition?.kind === "main")
            agents.push({
              id,
              name: definition.name,
              color: definition.config?.color,
              runtime: definition.config?.runtime,
              effort: definition.config?.effort,
              staticAvatar: !!definition.config?.avatars?.static,
            });
        }
        if (page.length < 100) return agents;
        after = page.at(-1)?.id;
      }
    },
  );

  ipcMain.handle(
    channels.agentEdit,
    async (event, ...args: unknown[]): Promise<AgentEdit | null> => {
      authorize(event, args, 1);
      const agentId = z.uuid().parse(args[0]);
      const entry = await registry.get(agentId);
      const revision = entry?.revision;
      const cfg = revision?.definition.config;
      if (!entry?.agent.enabled || revision?.definition.kind !== "main" || !cfg)
        return null;
      const { folders: grants, avatars, ...settings } = cfg;
      const folders = grants.map((grant) => ({ ...grant, id: randomUUID() }));
      editFolders = {
        revision: revision.id,
        paths: new Map(folders.map(({ id, path }) => [id, path])),
      };
      return {
        folders,
        draft: {
          ...settings,
          accountId: settings.accountId ?? "",
          name: revision.definition.name,
          edit: { agentId, baseRevisionId: revision.id },
          folders: folders.map(({ id, mode }) => ({ id, mode })),
          avatars: Object.fromEntries(
            Object.keys(avatars ?? {}).map((state) => [state, revision.id]),
          ),
        },
      };
    },
  );

  ipcMain.handle(channels.avatarRead, async (event, ...args: unknown[]) => {
    authorize(event, args, 2);
    const id = z.uuid().parse(args[0]);
    const state = avatarState.parse(args[1]);
    const entry = await registry.get(id);
    const revision = entry?.revision;
    const ext = revision?.definition.config?.avatars?.[state];
    if (!entry?.agent.enabled || revision?.definition.kind !== "main" || !ext)
      return null;
    return clips.read(revision.id, state, ext);
  });

  ipcMain.handle(
    channels.folder,
    async (event, ...args: unknown[]): Promise<Folder | null> => {
      authorize(event, args, 0);
      if (picking) return null;
      picking = true;
      try {
        const { filePaths } = await dialog.showOpenDialog(window, {
          properties: ["openDirectory"],
        });
        const selected = filePaths[0];
        if (!selected) return null;
        const path = await realpath(selected);
        if (path.length > 4096 || !(await stat(path)).isDirectory())
          return null;
        for (const [id, value] of picked)
          if (path === value) return { id, path };
        if (picked.size >= 256)
          throw new Error(
            "Too many folders selected. Restart AgentOS and try again.",
          );
        const id = randomUUID();
        picked.set(id, path);
        return { id, path };
      } finally {
        picking = false;
      }
    },
  );

  ipcMain.handle(
    channels.activate,
    async (event, ...args: unknown[]): Promise<Activation> => {
      authorize(event, args, 1);
      const parsed = draft.safeParse(args[0]);
      if (!parsed.success)
        return { error: "Review the agent settings and try again." };
      if (activating || uploading || deleting)
        return { error: "An activation is already in progress." };
      if (!ready())
        return {
          error: "Resolve startup failures and retry the checks first.",
        };
      activating = true;
      try {
        const { name, revisionId, folders, avatars, edit, ...settings } =
          parsed.data;
        if (!(await runtimes.eligible(settings)))
          return {
            error:
              "Connect a runtime account and choose one of its supported models first.",
          };
        const id = edit?.agentId ?? revisionId;
        const agent = {
          id,
          name,
          color: settings.color,
          runtime: settings.runtime,
          effort: settings.effort,
          staticAvatar: !!avatars?.static,
        };
        const existing = await registry.get(id, revisionId);
        if (
          existing?.agent.enabled &&
          existing.agent.activeRevisionId === revisionId &&
          isDeepStrictEqual(completed, parsed.data)
        )
          return { agent };
        const base = edit ? await registry.get(id) : undefined;
        if (
          edit &&
          (revisionId === edit.baseRevisionId ||
            !base?.agent.enabled ||
            base.revision?.id !== edit.baseRevisionId ||
            base.revision.definition.kind !== "main" ||
            !base.revision.definition.config)
        )
          return {
            error: "The active revision changed. Reopen Edit and try again.",
          };
        const media = clips.resolve(
          avatars,
          edit && {
            revision: edit.baseRevisionId,
            refs: base?.revision?.definition.config?.avatars ?? {},
          },
        );
        const grants = [];
        for (const { id, mode } of folders) {
          const path =
            picked.get(id) ??
            (edit && editFolders?.revision === edit.baseRevisionId
              ? editFolders?.paths.get(id)
              : undefined);
          if (!path)
            return {
              error: "Select each workspace folder using the folder picker.",
            };
          grants.push({ path, mode });
        }
        const definition = {
          name,
          kind: "main" as const,
          config: {
            ...settings,
            folders: grants,
            avatars: media.refs,
            ...(base?.revision?.definition.config?.memoryGrants && {
              memoryGrants: base.revision.definition.config.memoryGrants,
            }),
          },
        };
        if (
          existing?.revision &&
          !isDeepStrictEqual(existing.revision.definition, definition)
        )
          return {
            error:
              "This revision ID already belongs to different settings. Start a new draft and try again.",
          };
        if (
          existing?.agent.enabled &&
          existing.agent.activeRevisionId === revisionId
        )
          return { agent };
        if (!ready())
          return {
            error: "Startup readiness changed. Retry the checks first.",
          };
        for (const { path } of grants) {
          if (
            (await realpath(path).catch(() => null)) !== path ||
            !(await stat(path).catch(() => null))?.isDirectory()
          )
            return {
              error:
                "A workspace folder changed. Select it again before activating.",
            };
        }
        return (
          (await runtimes.withBinding(
            settings,
            async (): Promise<Activation> => {
              if (!existing?.revision) {
                await registry.create({
                  agentId: id,
                  revisionId,
                  author: "local-user",
                  reason: edit
                    ? "Edited from AgentOS setup"
                    : "Added from AgentOS setup",
                  definition,
                });
              }
              await media.save(revisionId);
              try {
                await registry.activate(id, revisionId, true);
              } catch {
                return {
                  error:
                    "The revision was saved, but activation could not be confirmed. Retry Activate with these settings.",
                };
              }
              completed = parsed.data;
              await media.discardStaged();
              removal.activated?.(id);
              return { agent };
            },
          )) ?? {
            error:
              "The selected account or model is no longer available. Review runtime settings and try again.",
          }
        );
      } catch {
        return {
          error:
            "The agent settings could not be saved or verified. Check storage and try again.",
        };
      } finally {
        activating = false;
      }
    },
  );

  ipcMain.handle(
    channels.agentDelete,
    async (event, ...args: unknown[]): Promise<Deletion> => {
      authorize(event, args, 1);
      const parsed = z.uuid().safeParse(args[0]);
      if (!parsed.success) return { error: "This agent could not be found." };
      const agentId = parsed.data;
      if (activating || uploading || deleting)
        return { error: "Wait for the current save to finish, then retry." };
      deleting = true;
      let release: (() => void) | undefined;
      try {
        if (!(await registry.get(agentId)))
          return { error: "This agent could not be found." };
        release = await removal.hold(agentId);
        // Resolved, so a symlinked data path can't hide a granted folder.
        const data = await realpath(removal.data);
        // Folders other agents were granted stay untouched too.
        const others: string[] = [];
        let after: string | undefined;
        while (true) {
          const page = await registry.list(after);
          for (const { id } of page) {
            if (id === agentId) continue;
            const config = (await registry.get(id))?.revision?.definition
              .config;
            others.push(...(config?.folders.map(({ path }) => path) ?? []));
          }
          if (page.length < 100) break;
          after = page.at(-1)?.id;
        }
        // The agent, its revisions, chat sessions and turns: one transaction.
        const { revisions, folders } = await registry.delete(agentId);
        if (editFolders && revisions.includes(editFolders.revision))
          editFolders = undefined;
        const granted = [...folders, ...others];
        // Never inside a granted folder's tree: a folder granted inside the
        // agent's own folder keeps that folder where it is.
        const untouched = (path: string) =>
          !granted.some((grant) => inside(grant, path));
        const { home, state } = agentFolders(data, agentId);
        const memoryRemoved =
          (await removal.removeMemory?.(agentId).then(
            () => true,
            () => false,
          )) ?? true;
        const memoryWarning = memoryRemoved
          ? {}
          : {
              warning:
                "The agent was deleted, but its private memory could not be removed.",
            };
        await Promise.all([
          ...revisions.map((revision) => clips.remove(revision)),
          // Runtime state holds a copy of account credentials: deleted, not
          // trashed.
          untouched(state) && rm(state, { recursive: true, force: true }),
        ]).catch((error: unknown) =>
          console.error(
            "Could not delete the agent's files:",
            error instanceof Error ? error.message : "Unknown error",
          ),
        );
        const folder = await lstat(home).catch(() => null);
        if (!folder) return { deleted: true, ...memoryWarning };
        if (!folder.isDirectory() || !untouched(home))
          return {
            deleted: true,
            warning: `The agent was deleted. Its folder stays at ${home}.`,
          };
        try {
          await removal.trash(home);
          return { deleted: true, ...memoryWarning };
        } catch {
          return {
            deleted: true,
            warning: `The agent was deleted, but its folder could not be moved to the Trash. It stays at ${home}.`,
          };
        }
      } catch {
        return {
          error: "The agent could not be deleted. Check storage and try again.",
        };
      } finally {
        release?.();
        deleting = false;
      }
    },
  );
}
