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
import { realpath, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type { loadStorage } from "../storage/module";
import { avatarState, draft, type Draft } from "../shared/draft";
import {
  channels,
  type Activation,
  type AgentEdit,
  type ChatAgent,
  type Folder,
} from "../shared/shell";

export interface Confirmation {
  available(): boolean;
  confirm(reason: string): Promise<void>;
}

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
  confirmation: Confirmation,
  ready: () => boolean,
  runtimes: Pick<Runtimes, "eligible" | "withBinding">,
  clips: Avatars,
) {
  const picked = new Map<string, string>();
  let editFolders: { revision: string; paths: Map<string, string> } | undefined;
  let picking = false;
  let activating = false;
  let uploading = false;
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
      if (activating || uploading)
        return { error: "An activation is already in progress." };
      if (!ready())
        return {
          error: "Resolve startup failures and retry the checks first.",
        };
      if (!confirmation.available())
        return {
          error: "Native Touch ID confirmation is unavailable on this Mac.",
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
          config: { ...settings, folders: grants, avatars: media.refs },
        };
        if (
          existing?.revision &&
          !isDeepStrictEqual(existing.revision.definition, definition)
        )
          return {
            error:
              "This revision ID already belongs to different settings. Start a new draft and try again.",
          };
        let after: string | undefined;
        while (true) {
          const page = await registry.list(after);
          if (page.some((agent) => agent.enabled && agent.id !== id))
            return { error: "This release supports one active local agent." };
          if (page.length < 100) break;
          after = page.at(-1)?.id;
        }
        if (
          existing?.agent.enabled &&
          existing.agent.activeRevisionId === revisionId
        )
          return { agent };
        try {
          await confirmation.confirm(
            `activate an AgentOS agent with ${settings.fullAccess ? "Full access" : "workspace-only access"}`,
          );
        } catch {
          return {
            error:
              "Confirmation was canceled or denied. Nothing was activated.",
          };
        }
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
}
