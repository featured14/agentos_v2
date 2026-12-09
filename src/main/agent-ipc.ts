import {
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import type { loadStorage } from "../storage/module";
import { draft } from "../shared/draft";
import {
  channels,
  type Activation,
  type ChatAgent,
  type Folder,
} from "../shared/shell";

export interface Confirmation {
  available(): boolean;
  confirm(reason: string): Promise<void>;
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
) {
  const picked = new Map<string, string>();
  let picking = false;
  let activating = false;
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
            });
        }
        if (page.length < 100) return agents;
        after = page.at(-1)?.id;
      }
    },
  );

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
      if (activating) return { error: "An activation is already in progress." };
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
        const { name, revisionId, folders, ...settings } = parsed.data;
        const grants = [];
        for (const { id, mode } of folders) {
          const path = picked.get(id);
          if (!path)
            return {
              error: "Select each workspace folder using the folder picker.",
            };
          grants.push({ path, mode });
        }
        const existing = await registry.get(revisionId, revisionId);
        if (!existing) {
          let after: string | undefined;
          while (true) {
            const page = await registry.list(after);
            if (page.some(({ enabled }) => enabled))
              return { error: "This release supports one active local agent." };
            if (page.length < 100) break;
            after = page.at(-1)?.id;
          }
        }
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
        // A caller-supplied UUID makes retries after a storage interruption idempotent.
        const id = revisionId;
        await registry.create({
          agentId: id,
          revisionId,
          author: "local-user",
          reason: "Added from AgentOS setup",
          definition: {
            name,
            kind: "main",
            config: { ...settings, folders: grants },
          },
        });
        await registry.activate(id, revisionId, true);
        return {
          agent: { id, name, color: settings.color, runtime: settings.runtime },
        };
      } catch {
        return {
          error: "The agent could not be saved. Check storage and try again.",
        };
      } finally {
        activating = false;
      }
    },
  );
}
