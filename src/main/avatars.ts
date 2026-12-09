import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  avatarExt,
  avatarState,
  avatarStates,
  maxAvatarBytes,
  type Draft,
} from "../shared/draft";

export const avatarUpload = z.strictObject({
  state: avatarState,
  ext: avatarExt,
  bytes: z.instanceof(ArrayBuffer),
});
type Upload = z.infer<typeof avatarUpload>;

export function videoHeader(ext: Upload["ext"], bytes: Buffer) {
  if (bytes.length < 16 || bytes.length > maxAvatarBytes) return false;
  if (ext === "webm")
    return (
      bytes.readUInt32BE(0) === 0x1a45dfa3 &&
      bytes.subarray(0, 64).includes("webm")
    );
  if (bytes.toString("ascii", 4, 8) !== "ftyp") return false;
  const brand = bytes.toString("ascii", 8, 12);
  return ext === "mov"
    ? brand === "qt  "
    : ["isom", "iso2", "mp41", "mp42", "avc1", "M4V ", "iso5", "iso6"].includes(
        brand,
      );
}

export async function cleanAvatarDrafts(data: string) {
  const entries = await readdir(data, { withFileTypes: true }).catch(() => []);
  await Promise.allSettled(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() && entry.name.startsWith("avatar-draft-"),
      )
      .map((entry) =>
        rm(join(data, entry.name), { recursive: true, force: true }),
      ),
  );
}

export function avatars(data: string) {
  let directory: Promise<string> | undefined;
  let cleanup: Promise<void> | undefined;
  const staged = new Map<
    string,
    { state: Upload["state"]; ext: Upload["ext"]; path: string }
  >();
  async function discard(id: string) {
    const entry = staged.get(id);
    if (!entry) return;
    await rm(entry.path, { force: true });
    staged.delete(id);
  }
  return {
    cleanAbandonedDrafts() {
      cleanup ??= cleanAvatarDrafts(data);
    },
    async stage({ state, ext, bytes }: Upload) {
      if (!videoHeader(ext, Buffer.from(bytes)))
        throw new Error("Unsupported video.");
      // Wait before staging so the startup sweep cannot remove a new draft.
      await cleanup;
      if (staged.size >= 15) throw new Error("Too many staged clips.");
      directory ??= mkdtemp(join(data, "avatar-draft-"));
      const path = await directory;
      const id = randomUUID();
      const entry = { state, ext, path: join(path, id) };
      staged.set(id, entry);
      try {
        await writeFile(entry.path, Buffer.from(bytes), {
          mode: 0o600,
          flag: "wx",
        });
      } catch (error) {
        staged.delete(id);
        throw error;
      }
      return id;
    },
    discard,
    resolve(input: Draft["avatars"]) {
      const files = avatarStates.flatMap((state) => {
        const id = input?.[state];
        if (!id) return [];
        const entry = staged.get(id);
        if (!entry || entry.state !== state)
          throw new Error("Select the clip again.");
        return [{ ...entry, id }];
      });
      return {
        refs: Object.fromEntries(files.map(({ state, ext }) => [state, ext])),
        async save(id: string) {
          if (!files.length) return;
          const destination = join(data, "avatars", id);
          await mkdir(destination, { recursive: true, mode: 0o700 });
          try {
            for (const { state, ext, path } of files)
              await copyFile(path, join(destination, `${state}.${ext}`));
          } catch (error) {
            await rm(destination, { recursive: true, force: true });
            throw error;
          }
        },
        async discardStaged() {
          await Promise.allSettled(files.map(({ id }) => discard(id)));
        },
      };
    },
    async stop() {
      if (directory)
        await rm(await directory, { recursive: true, force: true });
    },
  };
}

export type Avatars = ReturnType<typeof avatars>;
