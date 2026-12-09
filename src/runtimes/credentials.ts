import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export class CredentialEncryptionUnavailable extends Error {
  constructor() {
    super(
      "Claude credential encryption is unavailable. Unlock the system keychain and try again.",
    );
  }
}

export function encryptedCredentials(
  storage: Pick<
    Electron.SafeStorage,
    "isAsyncEncryptionAvailable" | "encryptStringAsync" | "decryptStringAsync"
  >,
) {
  async function requireEncryption() {
    if (
      process.platform !== "darwin" ||
      !(await storage.isAsyncEncryptionAvailable())
    )
      throw new CredentialEncryptionUnavailable();
  }
  return {
    requireEncryption,
    async read(home: string) {
      const path = join(home, "token.enc");
      const blob = await readFile(path).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        },
      );
      if (blob === null) return null;
      await requireEncryption();
      const { result, shouldReEncrypt } =
        await storage.decryptStringAsync(blob);
      if (shouldReEncrypt) {
        const updated = await storage.encryptStringAsync(result);
        const temporary = join(home, `token-${randomUUID()}.tmp`);
        try {
          await writeFile(temporary, updated, { mode: 0o600, flag: "wx" });
          await rename(temporary, path);
        } finally {
          await rm(temporary, { force: true });
        }
      }
      return result;
    },
    async write(home: string, token: string) {
      await requireEncryption();
      await writeFile(
        join(home, "token.enc"),
        await storage.encryptStringAsync(token),
        {
          mode: 0o600,
          flag: "wx",
        },
      );
    },
  };
}

export type Credentials = ReturnType<typeof encryptedCredentials>;
