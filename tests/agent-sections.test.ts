import { expect, it } from "vitest";
import {
  firstInvalidSection,
  sectionError,
  sections,
} from "../src/renderer/agent-sections";

const ready = { name: "Mira", persona: "" };

it("reports what keeps each section from being saved", () => {
  expect(sections.map((_, index) => sectionError(index, ready, true))).toEqual([
    "",
    "",
    "",
    "",
    "",
  ]);
  expect(sectionError(0, { ...ready, name: "  " }, true)).toBe(
    "Enter a name for your agent.",
  );
  expect(sectionError(0, { ...ready, persona: "x".repeat(8001) }, true)).toBe(
    "Shorten the persona to 8,000 characters or fewer.",
  );
  expect(sectionError(2, ready, false)).toBe(
    "Choose a connected account and a supported model and effort.",
  );
  // Only the Runtime section depends on the runtime binding.
  expect(sectionError(0, ready, false)).toBe("");
  expect(sectionError(4, ready, false)).toBe("");
});

it("finds the first section to fix before saving", () => {
  expect(firstInvalidSection(ready, true)).toBe(-1);
  expect(firstInvalidSection(ready, false)).toBe(2);
  expect(firstInvalidSection({ ...ready, name: "" }, false)).toBe(0);
});
