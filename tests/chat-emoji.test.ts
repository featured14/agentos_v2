import { expect, it } from "vitest";
import {
  emojiQuery,
  matchEmoji,
  replaceShortcodes,
  typedEmoji,
} from "../src/renderer/emoji/shortcodes";

it.each([
  [":)", "🙂"],
  [":D", "😄"],
  [";)", "😉"],
  [":(", "😞"],
  [":P", "😛"],
  ["<3", "❤️"],
  [":'(", "😢"],
])("converts %s only after a typed space", (face, emoji) => {
  expect(typedEmoji(face, face.length, face.slice(-1))).toBeUndefined();
  expect(typedEmoji(face + " tail", face.length + 1, " ")).toEqual({
    start: 0,
    replacement: emoji + " ",
  });
});

it("resolves full shortcodes and aliases without touching code or URLs", () => {
  expect(
    replaceShortcodes(
      ":tada: :rofl: :rolling_on_the_floor_laughing: :+1: :unknown:",
    ),
  ).toBe("🎉 🤣 🤣 👍 :unknown:");
  expect(typedEmoji("hi :tada:!", 9, ":")).toEqual({
    start: 3,
    replacement: "🎉",
  });
  const literal =
    "`:) :tada:`\n\n~~~text\n:) :tada:\n~~~~\n\n    :tada:\nhttps://example.test/:tada:";
  expect(replaceShortcodes(literal + "\n:tada:")).toBe(literal + "\n🎉");
  for (const text of [
    "`:) ",
    "~~~\n:) ",
    "    :) ",
    "https://example.test/:) ",
  ]) {
    expect(typedEmoji(text, text.length, " ")).toBeUndefined();
  }
  for (const text of [
    "`:tada:",
    "~~~\n:tada:",
    "https://example.test/:tada:",
  ]) {
    expect(typedEmoji(text, text.length, ":")).toBeUndefined();
  }
});

it("finds the shortcode at the caret and puts prefix matches before substring matches", () => {
  expect(emojiQuery("hey :ro!", 7)).toEqual({ start: 4, query: "ro" });
  for (const text of [":r", "`code :ro", "https://example.test/:ro", "\\:ro"]) {
    expect(emojiQuery(text, text.length)).toBeUndefined();
  }
  const names = matchEmoji("ro").map((emoji) => emoji.name);
  expect(names).toContain("rofl");
  expect(names.some((name) => name.startsWith("ro"))).toBe(true);
  const mixed = matchEmoji("rolling").map((emoji) => emoji.name);
  expect(mixed).toEqual(
    expect.arrayContaining([
      "rolling_on_the_floor_laughing",
      "face_with_rolling_eyes",
    ]),
  );
  expect(mixed.indexOf("rolling_on_the_floor_laughing")).toBeLessThan(
    mixed.indexOf("face_with_rolling_eyes"),
  );
});

it("needs a non-word character or the start before a shortcode, like Slack", () => {
  expect(replaceShortcodes("1:100:2 a:tada: (:tada:) :tada:")).toBe(
    "1:100:2 a:tada: (🎉) 🎉",
  );
});

it("scans a long unbroken token in linear time", () => {
  const token = "a".repeat(64 * 1024) + ":";
  const started = performance.now();
  replaceShortcodes(token);
  emojiQuery(token + " :ro", token.length + 4);
  typedEmoji(token + " :tada:", token.length + 7, ":");
  for (const run of [
    "a.".repeat(32 * 1024),
    "~".repeat(64 * 1024),
    "a\u2028".repeat(32 * 1024),
  ])
    replaceShortcodes(run + ":tada:");
  expect(performance.now() - started).toBeLessThan(50);
});

it("keeps URLs right after punctuation literal", () => {
  for (const url of [
    "...https://example.test/:tada:",
    "-https://example.test/:tada:",
    "1.https://example.test/:tada:",
  ]) {
    expect(replaceShortcodes(url + " :tada:")).toBe(url + " 🎉");
    const draft = url.replace(/:tada:$/, "(:ta");
    expect(emojiQuery(draft, draft.length)).toBeUndefined();
  }
});

it("keeps a fence whose info string has a line separator", () => {
  const fence = "~~~lang\u2028note\n:tada:\n~~~";
  expect(replaceShortcodes(fence + "\n:tada:")).toBe(fence + "\n🎉");
  const draft = "~~~lang\u2028note\n:tada:";
  expect(typedEmoji(draft, draft.length, ":")).toBeUndefined();
});

it("closes a CRLF fence so shortcodes after it convert", () => {
  for (const fence of ["~~~\r\n:tada:\r\n~~~", "```js\r\n:tada:\r\n``` "]) {
    expect(replaceShortcodes(fence + "\r\n:tada:")).toBe(fence + "\r\n🎉");
    expect(replaceShortcodes(fence)).toBe(fence);
  }
});

it("keeps converting after an unclosed backtick in a sent message, not in a draft", () => {
  expect(replaceShortcodes("it`s :tada:")).toBe("it`s 🎉");
  expect(replaceShortcodes("a `` b ` :tada: `` :tada:")).toBe(
    "a `` b ` :tada: `` 🎉",
  );
  expect(replaceShortcodes("``` :tada:")).toBe("``` 🎉");
  expect(typedEmoji("it`s :tada:", 11, ":")).toBeUndefined();
  expect(emojiQuery("it`s :ta", 8)).toBeUndefined();
});

it("reads a line that starts with an inline code span as text, not a fence", () => {
  for (const span of ["`x`", "``x``", "```x```", "```x``` y"]) {
    expect(replaceShortcodes(`${span} :tada:\n:tada:`)).toBe(`${span} 🎉\n🎉`);
  }
  const fence = "```js title\n:tada:\n```";
  expect(replaceShortcodes(fence + "\n:tada:")).toBe(fence + "\n🎉");
  const draft = "```x``` y\n:tada:";
  expect(typedEmoji(draft, draft.length, ":")).toEqual({
    start: 10,
    replacement: "🎉",
  });
});

it("scans many unclosed backtick runs in linear time", () => {
  let runs = "";
  for (let length = 1; runs.length < 32 * 1024; length++)
    runs += "`".repeat(length) + " ";
  const started = performance.now();
  for (const text of [
    runs + "a".repeat(32 * 1024) + " :tada:",
    "`".repeat(32 * 1024) + "a".repeat(32 * 1024) + "`\n:tada:",
    "~".repeat(64 * 1024),
  ])
    replaceShortcodes(text);
  expect(performance.now() - started).toBeLessThan(50);
});
