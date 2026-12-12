import type { RuntimeId } from "../shared/runtimes";

/** Preferred title models and efforts, in order, when the account offers them. */
export const cheapTitleSettings: Record<
  RuntimeId,
  { models: readonly string[]; efforts: readonly string[] }
> = {
  claude: {
    models: ["claude-haiku-5-5", "haiku", "claude-haiku-4-5"],
    efforts: ["low", "medium", "high", "xhigh", "max"],
  },
  codex: {
    models: ["gpt-6-luna", "gpt-5.6-luna"],
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh"],
  },
};
