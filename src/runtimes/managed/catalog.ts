import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const stableVersion = z
  .string()
  .regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/);
export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const artifactSize = z
  .number()
  .int()
  .positive()
  .max(512 * 1024 * 1024);

export interface Release {
  url: string;
  size: number;
  sha256: string;
  crossCheck?: { sha256: string };
  packaging: "binary" | "binary.zst" | "tar.gz";
  unpacked?: { size: number; sha256: string };
}

const catalogLimit = 4 * 1024 * 1024;

export type Fetch = (
  url: string,
  init: RequestInit,
  allowedHosts: readonly string[],
) => Promise<Response>;

export function releaseUrl(url: string, allowedHosts: readonly string[]) {
  const target = new URL(url);
  if (
    target.protocol !== "https:" ||
    !allowedHosts.includes(target.hostname) ||
    target.username ||
    target.password ||
    target.port
  ) {
    throw new Error("Unapproved runtime release host.");
  }
  return target;
}

export async function fetchRelease(
  fetch: Fetch,
  allowedHosts: readonly string[],
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const signal = init.signal ?? AbortSignal.timeout(10 * 60_000);
  for (let redirects = 0; redirects < 5; redirects++) {
    const target = releaseUrl(url, allowedHosts);
    const headers = new Headers(init.headers);
    headers.set("User-Agent", "AgentOS-updater");
    const response = await fetch(
      target.href,
      {
        ...init,
        credentials: "omit",
        redirect: "manual",
        signal,
        headers,
      },
      allowedHosts,
    );
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location)
        throw new Error("Runtime release redirect missing location.");
      url = new URL(location, target).href;
      continue;
    }
    if (response.ok || response.status === 304) return response;
    await response.body?.cancel();
    throw new Error(`Runtime release server returned HTTP ${response.status}.`);
  }
  throw new Error("Too many runtime release redirects.");
}

export async function releaseText(response: Response): Promise<string> {
  if (!response.body) throw new Error("Empty runtime release response.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = response.body.getReader();
  let bytes = 0;
  let result = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      bytes += value.byteLength;
      if (bytes > catalogLimit)
        throw new Error("Runtime release list is too large.");
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

const catalogEntry = z.object({
  url: z.url(),
  etag: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[\x20-\x7e]+$/),
  contents: z.string().max(catalogLimit),
});

/** Only release metadata is cached. A failed request stays a failed check. */
export function catalogReader(
  fetch: Fetch,
  hosts: readonly string[],
  directory?: string,
) {
  return async (key: string, url: string) => {
    const path = directory && join(directory, key + ".json");
    let cached: z.infer<typeof catalogEntry> | undefined;
    if (directory && path) {
      try {
        const [dir, file] = await Promise.all([lstat(directory), lstat(path)]);
        if (dir.isDirectory() && file.isFile() && file.size <= catalogLimit) {
          const entry = catalogEntry.parse(
            JSON.parse(await readFile(path, "utf8")),
          );
          if (entry.url === url) cached = entry;
        }
      } catch {
        // A missing or unreadable cache does not affect release checks.
      }
    }
    const response = await fetchRelease(fetch, hosts, url, {
      signal: AbortSignal.timeout(30_000),
      headers: cached ? { "If-None-Match": cached.etag } : {},
    });
    if (response.status === 304 && cached) return cached.contents;
    const contents = await releaseText(response);
    const etag = response.headers.get("etag");
    if (
      directory &&
      path &&
      etag &&
      catalogEntry.safeParse({ url, etag, contents }).success
    ) {
      const temp = join(directory, randomUUID() + ".tmp");
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if ((await lstat(directory)).isDirectory()) {
          await writeFile(temp, JSON.stringify({ url, etag, contents }), {
            mode: 0o600,
            flag: "wx",
          });
          await rename(temp, path);
        }
      } catch {
        // Caching is optional and cannot change the response.
      } finally {
        await rm(temp, { force: true }).catch(() => undefined);
      }
    }
    return contents;
  };
}
