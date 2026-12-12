import { expect, it, vi } from "vitest";
import { runtimeCheck } from "../src/main/runtime-checks";

it("reports an absent managed runtime as a warning with the in-app recovery location", async () => {
  const detect = vi.fn().mockResolvedValue(null);
  expect(await runtimeCheck("claude", "Claude Code", detect).run()).toEqual({
    state: "warning",
    detail: "Claude Code is unavailable. Check System > Updates.",
  });
  expect(detect).toHaveBeenCalledWith("claude");
});
