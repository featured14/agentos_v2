import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { artifactSize, sha256, stableVersion } from "./catalog";
import type { RuntimeBinaryManifest } from "./manifest";

export const tool = promisify(execFile);
const toolOptions = { env: {}, timeout: 30_000, maxBuffer: 256 * 1024 };
const safeFile = z
  .string()
  .regex(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/)
  .refine((path) =>
    path.split("/").every((part) => part !== "." && part !== ".."),
  );
const fileInfo = z.object({
  path: safeFile,
  sha256,
  size: z
    .number()
    .int()
    .min(0)
    .max(512 * 1024 * 1024),
  identity: z
    .strictObject({
      dev: z.number().int().nonnegative(),
      ino: z.number().int().nonnegative(),
      mtimeMs: z.number().finite(),
      ctimeMs: z.number().finite(),
      mode: z.number().int().nonnegative(),
      signed: z.boolean(),
    })
    .optional(),
});
export const receiptSchema = z.object({
  version: stableVersion,
  target: safeFile,
  source: z.url(),
  archiveSha256: sha256,
  teamId: z.string(),
  verifiedAt: z.iso.datetime(),
  quarantined: z.boolean(),
  files: z.array(fileInfo).min(1).max(512),
});
export type Receipt = z.infer<typeof receiptSchema>;

export async function receiptFiles(
  root: string,
  files: Receipt["files"],
  signed: Set<string>,
): Promise<Receipt["files"]> {
  return Promise.all(
    files.map(async (file) => {
      const info = await lstat(join(root, file.path));
      return {
        ...file,
        identity: {
          dev: info.dev,
          ino: info.ino,
          mtimeMs: info.mtimeMs,
          ctimeMs: info.ctimeMs,
          mode: info.mode,
          signed: signed.has(file.path),
        },
      };
    }),
  );
}

/** No hashing or probes: accept only the exact files recorded after verification. */
export async function verifyReceipt(
  root: string,
  manifest: RuntimeBinaryManifest,
  receipt: Receipt,
  checkTeam = verifyTeam,
) {
  const expected = new Map(receipt.files.map((file) => [file.path, file]));
  if (expected.size !== receipt.files.length)
    throw new Error("Runtime receipt contains duplicate paths.");
  if (
    receipt.files.reduce((sum, file) => sum + file.size, 0) >
    768 * 1024 * 1024
  )
    throw new Error("Runtime package exceeds the unpacked size limit.");
  const executables = new Set([
    manifest.entrypoint,
    ...manifest.verify.executables,
  ]);
  for (const path of executables) {
    if (!expected.get(path)?.identity?.signed)
      throw new Error("Runtime receipt lacks verified executable metadata.");
  }
  let count = 0;
  let files = 0;
  async function walk(dir: string, depth: number) {
    if (depth > 8 || !(await lstat(join(root, dir))).isDirectory())
      throw new Error("Invalid runtime directory.");
    for (const name of await readdir(join(root, dir))) {
      if (++count > 512)
        throw new Error("Runtime package has too many entries.");
      const path = safeFile.parse(dir ? `${dir}/${name}` : name);
      const info = await lstat(join(root, path));
      if (info.isDirectory()) {
        await walk(path, depth + 1);
        continue;
      }
      if (path === "install.json") continue;
      const file = expected.get(path);
      const saved = file?.identity;
      if (
        !file ||
        !saved ||
        !info.isFile() ||
        info.nlink !== 1 ||
        info.size !== file.size ||
        info.dev !== saved.dev ||
        info.ino !== saved.ino ||
        info.mtimeMs !== saved.mtimeMs ||
        info.ctimeMs !== saved.ctimeMs ||
        info.mode !== saved.mode ||
        (info.mode & 0o777) !== (saved.signed ? 0o555 : 0o444)
      )
        throw new Error("Runtime metadata differs from the verified receipt.");
      files++;
    }
  }
  await walk("", 0);
  if (files !== expected.size) throw new Error("Runtime files are missing.");
  for (const path of executables)
    await checkTeam(join(root, path), manifest.verify.appleTeamId);
}

export async function fileDigest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyArtifact(
  path: string,
  expected: { size: number; sha256: string },
) {
  const file = await lstat(path);
  if (!file.isFile() || file.size !== artifactSize.parse(expected.size)) {
    throw new Error("Runtime download size does not match the release list.");
  }
  if ((await fileDigest(path)) !== sha256.parse(expected.sha256)) {
    throw new Error("Runtime SHA-256 does not match the release list.");
  }
}

export async function verifyTeam(path: string, teamId: string): Promise<void> {
  if (!/^[A-Z0-9]{10}$/.test(teamId))
    throw new Error("Invalid runtime Team ID.");
  try {
    await tool(
      "/usr/bin/codesign",
      [
        "--verify",
        "--strict",
        "--all-architectures",
        `-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${teamId}"`,
        path,
      ],
      toolOptions,
    );
  } catch {
    throw new Error(
      `Apple signature verification failed for runtime Team ID ${teamId}.`,
    );
  }
}

export async function quarantined(path: string) {
  const { stdout } = await tool("/usr/bin/xattr", [path], toolOptions);
  return stdout.split("\n").includes("com.apple.quarantine");
}

export async function verifyTree(
  root: string,
  manifest: RuntimeBinaryManifest,
  version: string,
  target: string,
  checkTeam = verifyTeam,
) {
  if (!(await lstat(root)).isDirectory())
    throw new Error("Invalid runtime version directory.");
  const files: Receipt["files"] = [];
  const signed = new Set<string>();
  let total = 0;
  let count = 0;
  async function walk(dir: string, depth: number) {
    if (depth > 8) throw new Error("Runtime package is nested too deeply.");
    for (const name of (await readdir(join(root, dir))).sort()) {
      if (++count > 512)
        throw new Error("Runtime package has too many entries.");
      const relative = safeFile.parse(dir ? `${dir}/${name}` : name);
      const path = join(root, relative);
      const info = await lstat(path);
      if (info.isDirectory()) {
        await walk(relative, depth + 1);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1)
        throw new Error("Runtime package contains a link or special file.");
      if (relative === "install.json") continue;
      total += info.size;
      if (total > 768 * 1024 * 1024)
        throw new Error("Runtime package exceeds the unpacked size limit.");
      const handle = await open(path, "r");
      const magic = Buffer.alloc(4);
      try {
        await handle.read(magic);
      } finally {
        await handle.close();
      }
      if (
        /^(feedface|feedfacf|cefaedfe|cffaedfe|cafebabe|cafebabf|bebafeca|bfbafeca)$/.test(
          magic.toString("hex"),
        )
      ) {
        await checkTeam(path, manifest.verify.appleTeamId);
        signed.add(relative);
      }
      files.push({
        path: relative,
        sha256: await fileDigest(path),
        size: info.size,
      });
    }
  }
  await walk("", 0);
  for (const path of [manifest.entrypoint, ...manifest.verify.executables]) {
    if (!signed.has(path))
      throw new Error(`Runtime package is missing signed code at ${path}.`);
  }
  const layout = manifest.verify.layout;
  if (layout === "single-binary") {
    if (files.length !== 1)
      throw new Error("Unexpected files in single-binary runtime.");
  } else {
    const file = files.find(({ path }) => path === layout.manifestFile);
    if (!file || file.size > 64 * 1024)
      throw new Error("Invalid runtime package manifest.");
    const metadata = z
      .object({
        version: stableVersion,
        target: z.string(),
        entrypoint: z.string(),
        layoutVersion: z.number().int(),
      })
      .parse(
        JSON.parse(await readFile(join(root, layout.manifestFile), "utf8")),
      );
    if (
      metadata.version !== version ||
      metadata.target !== target ||
      metadata.entrypoint !== manifest.entrypoint ||
      !layout.supportedLayoutVersions.includes(metadata.layoutVersion)
    ) {
      throw new Error("Runtime package layout does not match the release.");
    }
  }
  return { files, signed, diskBytes: total };
}
