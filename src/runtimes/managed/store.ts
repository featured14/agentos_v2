import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { stableVersion } from "./catalog";

const stateSchema = z.strictObject({
  channel: z.literal("stable"),
  current: stableVersion.optional(),
  previous: stableVersion.optional(),
  repairVersion: stableVersion.optional(),
  availableVersion: stableVersion.optional(),
  lastCheckedAt: z.iso.datetime().optional(),
  blocked: z.boolean().optional(),
});
export type StoreState = z.infer<typeof stateSchema>;

export function runtimeStore(data: string, id: string, target: string) {
  const component = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/);
  const base = join(data, "runtimes");
  const root = join(base, component.parse(id));
  const versions = join(root, "versions");
  const staging = join(root, "staging");
  const broken = join(root, "broken");
  const statePath = join(root, "state.json");
  const targetName = component.parse(target);
  const directoryName = (version: string) =>
    `${stableVersion.parse(version)}-${targetName}`;
  const versionPath = (version: string) =>
    join(versions, directoryName(version));

  return {
    versionPath,
    stagePath: () => join(staging, randomUUID()),
    async prepare() {
      for (const dir of [base, root, versions, staging, broken]) {
        await mkdir(dir, { mode: 0o700 }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          },
        );
        if (!(await lstat(dir)).isDirectory())
          throw new Error("Runtime store contains an invalid directory.");
      }
      for (const name of await readdir(staging))
        await rm(join(staging, name), { recursive: true, force: true });
    },
    async read(): Promise<StoreState> {
      try {
        const file = await lstat(statePath);
        if (!file.isFile() || file.size > 4096)
          throw new Error("Invalid runtime state file.");
        return stateSchema.parse(JSON.parse(await readFile(statePath, "utf8")));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return { channel: "stable" };
        throw error;
      }
    },
    async write(state: StoreState) {
      const temp = join(root, `state-${randomUUID()}.tmp`);
      try {
        await writeFile(temp, JSON.stringify(stateSchema.parse(state)), {
          mode: 0o600,
          flag: "wx",
        });
        await rename(temp, statePath);
      } finally {
        await rm(temp, { force: true });
      }
    },
    async moveBroken(version: string) {
      await rename(
        versionPath(version),
        join(broken, `${Date.now()}-${randomUUID()}-${directoryName(version)}`),
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    },
    async sweep(keep: Set<string>) {
      const names = new Set([...keep].map(directoryName));
      for (const name of await readdir(versions)) {
        if (name.endsWith(`-${targetName}`) && !names.has(name)) {
          await rm(join(versions, name), { recursive: true, force: true });
        }
      }
      // Retain the newest broken version for diagnosis.
      const damaged = (await readdir(broken)).sort().reverse();
      for (const name of damaged.slice(1))
        await rm(join(broken, name), { recursive: true, force: true });
    },
  };
}
