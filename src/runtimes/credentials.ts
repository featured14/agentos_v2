import { readFile, writeFile } from "node:fs/promises";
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
    "isEncryptionAvailable" | "encryptString" | "decryptString"
  >,
) {
  function requireEncryption() {
    if (process.platform !== "darwin" || !storage.isEncryptionAvailable())
      throw new CredentialEncryptionUnavailable();
  }
  return {
    requireEncryption,
    async read(home: string) {
      const blob = await readFile(join(home, "token.enc")).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        },
      );
      if (blob === null) return null;
      requireEncryption();
      return storage.decryptString(blob);
    },
    async write(home: string, token: string) {
      requireEncryption();
      await writeFile(join(home, "token.enc"), storage.encryptString(token), {
        mode: 0o600,
        flag: "wx",
      });
    },
  };
}

export type Credentials = ReturnType<typeof encryptedCredentials>;
