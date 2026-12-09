import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { config, draft, type Draft } from "../src/shared/draft";

const workspaceId = randomUUID();
const valid: Draft = {
  revisionId: randomUUID(),
  accountId: randomUUID(),
  name: "  Mira  ",
  color: "Teal",
  persona: "Help with research.",
  preset: "personal",
  runtime: "claude",
  model: "sonnet",
  effort: "medium",
  fullAccess: false,
  folders: [{ id: workspaceId, mode: "read" }],
};

it("accepts a bounded draft and normalizes its name", () => {
  expect(draft.parse(valid)).toMatchObject({
    name: "Mira",
    folders: valid.folders,
  });
});

it("accepts a blank persona with the wizard's compatibility preset", () => {
  expect(draft.parse({ ...valid, persona: "", preset: "blank" })).toMatchObject(
    {
      persona: "",
      preset: "blank",
    },
  );
});

it.each([
  { name: "   " },
  { revisionId: "bad" },
  { accountId: "bad" },
  { runtime: "gemini" },
  { effort: "bad effort!" },
  { fullAccess: "true" },
  { accessToken: "not-an-input" },
  { persona: "A".repeat(8001) },
  { folders: [{ id: workspaceId, mode: "admin" }] },
  { folders: [{ id: workspaceId, path: "/tmp", mode: "read" }] },
  { folders: [valid.folders[0], valid.folders[0]] },
])("rejects malformed or unsupported settings %#", (patch) => {
  expect(draft.safeParse({ ...valid, ...patch }).success).toBe(false);
});

it("validates stored configurations structurally and rejects relative paths on the registry bus", () => {
  const { name, revisionId, folders, ...settings } = valid;
  expect(draft.parse({ name, revisionId, folders, ...settings })).toBeDefined();
  expect(
    config.safeParse({
      ...settings,
      folders: [{ path: "/tmp/work", mode: "write" }],
    }).success,
  ).toBe(true);
  expect(
    config.safeParse({
      ...settings,
      folders: [{ path: "../tmp", mode: "write" }],
    }).success,
  ).toBe(false);
  expect(
    config.safeParse({ ...settings, model: "bad model!", folders: [] }).success,
  ).toBe(false);
});
