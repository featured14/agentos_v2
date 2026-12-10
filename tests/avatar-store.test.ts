import { expect, it, vi } from "vitest";
import type { AvatarAsset } from "../src/shared/shell";
import { createAvatarStore } from "../src/renderer/avatar-store";

const png = (byte: number): AvatarAsset => ({
  bytes: new Uint8Array([byte]),
  ext: "png",
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function store(read: (agentId: string) => Promise<AvatarAsset | null>) {
  const revoked: string[] = [];
  const avatars = createAvatarStore(
    read,
    async (file) => `blob:${file.bytes[0]}`,
    (url) => revoked.push(url),
  );
  const changes = vi.fn();
  avatars.subscribe(changes);
  return { avatars, revoked, changes };
}

const settle = () => new Promise((done) => setTimeout(done));

it("reads each agent's avatar once for every place that shows it", async () => {
  const read = vi.fn(async (agentId: string) =>
    agentId === "mira" ? png(1) : null,
  );
  const { avatars, changes } = store(read);
  avatars.load("mira");
  avatars.load("mira");
  avatars.load("nico");
  expect(avatars.get("mira")).toBeUndefined();
  await settle();
  avatars.load("mira");
  expect(read).toHaveBeenCalledTimes(2);
  expect(avatars.get("mira")).toBe("blob:1");
  // Read, but no image: the fallback stays.
  expect(avatars.get("nico")).toBeNull();
  expect(changes).toHaveBeenCalledTimes(2);
});

it("keeps the old image until a saved one is in, then frees it", async () => {
  const next = deferred<AvatarAsset | null>();
  const read = vi
    .fn<(agentId: string) => Promise<AvatarAsset | null>>()
    .mockResolvedValueOnce(png(1))
    .mockReturnValueOnce(next.promise);
  const { avatars, revoked } = store(read);
  avatars.load("mira");
  await settle();
  const saving = avatars.reload("mira");
  expect(avatars.get("mira")).toBe("blob:1");
  next.resolve(png(2));
  await saving;
  expect(avatars.get("mira")).toBe("blob:2");
  expect(revoked).toEqual(["blob:1"]);
});

it("lets only the latest read land", async () => {
  const first = deferred<AvatarAsset | null>();
  const second = deferred<AvatarAsset | null>();
  const read = vi
    .fn<(agentId: string) => Promise<AvatarAsset | null>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { avatars, revoked } = store(read);
  const older = avatars.reload("mira");
  const newer = avatars.reload("mira");
  second.resolve(png(2));
  await newer;
  first.resolve(png(1));
  await older;
  expect(avatars.get("mira")).toBe("blob:2");
  expect(revoked).toEqual(["blob:1"]);
});

it("drops a removed avatar, and a read still under way for it", async () => {
  const pending = deferred<AvatarAsset | null>();
  const read = vi
    .fn<(agentId: string) => Promise<AvatarAsset | null>>()
    .mockResolvedValueOnce(png(1))
    .mockReturnValueOnce(pending.promise);
  const { avatars, revoked } = store(read);
  avatars.load("mira");
  await settle();
  const saving = avatars.reload("mira");
  avatars.forget("mira");
  expect(avatars.get("mira")).toBeUndefined();
  expect(revoked).toEqual(["blob:1"]);
  pending.resolve(png(2));
  await saving;
  expect(avatars.get("mira")).toBeUndefined();
  expect(revoked).toEqual(["blob:1", "blob:2"]);
});

it("falls back after a failed read, and keeps a shown image when a reload fails", async () => {
  const read = vi
    .fn<(agentId: string) => Promise<AvatarAsset | null>>()
    .mockRejectedValueOnce(new Error("gone"))
    .mockResolvedValueOnce(png(1))
    .mockRejectedValueOnce(new Error("gone"));
  const { avatars } = store(read);
  avatars.load("mira");
  await settle();
  expect(avatars.get("mira")).toBeNull();
  await avatars.reload("mira");
  expect(avatars.get("mira")).toBe("blob:1");
  await avatars.reload("mira");
  expect(avatars.get("mira")).toBe("blob:1");
});

it("keeps the shown image when a new one can't be converted", async () => {
  const read = vi.fn(async () => png(1));
  const toUrl = vi
    .fn<(file: AvatarAsset) => Promise<string>>()
    .mockRejectedValueOnce(new Error("undecodable"))
    .mockResolvedValueOnce("blob:1")
    .mockRejectedValueOnce(new Error("undecodable"));
  const revoked: string[] = [];
  const avatars = createAvatarStore(read, toUrl, (url) => revoked.push(url));
  await avatars.reload("mira");
  expect(avatars.get("mira")).toBeNull();
  await avatars.reload("mira");
  await avatars.reload("mira");
  expect(avatars.get("mira")).toBe("blob:1");
  expect(revoked).toEqual([]);
});

it("frees a deleted agent's image without redrawing the leaving avatars", async () => {
  const { avatars, revoked, changes } = store(async () => png(1));
  avatars.load("mira");
  await settle();
  changes.mockClear();
  avatars.forget("mira", { quiet: true });
  expect(changes).not.toHaveBeenCalled();
  expect(revoked).toEqual(["blob:1"]);
  expect(avatars.get("mira")).toBeUndefined();
});
