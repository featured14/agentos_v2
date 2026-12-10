import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  open,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  avatarExt,
  avatarMatches,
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
type StoredAvatar = Pick<Upload, "state" | "ext"> & { path: string };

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

function imageHeader(ext: Upload["ext"], bytes: Buffer) {
  if (bytes.length < 16 || bytes.length > maxAvatarBytes) return false;
  switch (ext) {
    case "png":
      return (
        bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
        bytes.toString("ascii", 12, 16) === "IHDR"
      );
    case "jpg":
      return bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
    case "webp":
      return (
        bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP"
      );
    default:
      return false;
  }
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
  const staged = new Map<string, StoredAvatar>();
  async function discard(id: string) {
    const entry = staged.get(id);
    if (!entry) return;
    await rm(entry.path, { force: true });
    staged.delete(id);
  }
  const savedPath = (
    revision: string,
    state: Upload["state"],
    ext: Upload["ext"],
  ) => join(data, "avatars", revision, `${state}.${ext}`);
  return {
    /** Deletes a revision's saved avatar files. */
    remove: (revision: string) =>
      rm(join(data, "avatars", revision), { recursive: true, force: true }),
    async read(revision: string, state: Upload["state"], ext: Upload["ext"]) {
      const file = await open(savedPath(revision, state, ext), "r").catch(
        () => null,
      );
      if (!file) return null;
      try {
        const { size } = await file.stat();
        if (!size || size > maxAvatarBytes) return null;
        const bytes = new Uint8Array(size);
        const { bytesRead } = await file.read(bytes);
        return bytesRead === size ? { bytes, ext } : null;
      } finally {
        await file.close();
      }
    },
    cleanAbandonedDrafts() {
      cleanup ??= cleanAvatarDrafts(data);
    },
    async stage({ state, ext, bytes }: Upload) {
      if (
        !avatarMatches(state, ext) ||
        !(state === "static" ? imageHeader : videoHeader)(
          ext,
          Buffer.from(bytes),
        )
      )
        throw new Error("Unsupported avatar file.");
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
    resolve(
      input: Draft["avatars"],
      previous?: {
        revision: string;
        refs: Partial<Record<Upload["state"], Upload["ext"]>>;
      },
    ) {
      const files = avatarStates.flatMap<StoredAvatar & { id?: string }>(
        (state) => {
          const id = input?.[state];
          if (!id) return [];
          if (previous && id === previous.revision) {
            const ext = previous.refs[state];
            if (!ext) throw new Error("No saved avatar for this slot.");
            return [
              {
                state,
                ext,
                path: savedPath(previous.revision, state, ext),
                id: undefined,
              },
            ];
          }
          const entry = staged.get(id);
          if (!entry || entry.state !== state)
            throw new Error("Select the clip again.");
          return [{ ...entry, id }];
        },
      );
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
          await Promise.allSettled(
            files.flatMap(({ id }) => (id ? [discard(id)] : [])),
          );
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
