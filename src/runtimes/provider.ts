import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { detectRuntime, searchPaths } from "../main/runtime-checks";
import type {
  Account,
  Detection,
  ModelInfo,
  RuntimeId,
} from "../shared/runtimes";
import { checkClaude, loginClaude } from "./claude";
import { checkCodex, loginCodex } from "./codex";
import type { Credentials } from "./credentials";
import { claudeTitle } from "./titles";

export type Profile = Pick<Account, "id" | "runtime">;
export type Checked = Pick<Account, "identity" | "plan" | "status"> & {
  models?: ModelInfo[];
};
export type Login = {
  signal: AbortSignal;
  waitForCode(submit: () => Promise<void>): void;
  verifying(): void;
};
export interface RuntimeProvider {
  detect(runtime: RuntimeId): Promise<Detection>;
  signIn(profile: Profile, bin: string, login: Login): Promise<Checked>;
  check(profile: Profile, bin: string, signal?: AbortSignal): Promise<Checked>;
  chatEnvironment?(profile: Profile): Promise<NodeJS.ProcessEnv | undefined>;
  /** A short chat title for a first message, from a Claude account's small
   *  model; undefined when it cannot be made. */
  title?(
    profile: Profile,
    bin: string,
    message: string,
    signal?: AbortSignal,
  ): Promise<string | undefined>;
  clear(profile: Profile): Promise<void>;
}
export function provider(
  data: string,
  helpers: string,
  credentials: Credentials,
  dialogExecutable?: string,
): RuntimeProvider {
  const home = ({ runtime, id }: Profile) =>
    join(data, "runtime-accounts", runtime, id);
  const baseEnv = () => ({
    PATH: searchPaths().join(":"),
    LANG: "en_US.UTF-8",
  });
  async function options(profile: Profile, signal?: AbortSignal) {
    const dir = home(profile);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return {
      cwd: dir,
      signal,
      env: {
        ...baseEnv(),
        HOME: dir,
        TMPDIR: dir,
        ...(profile.runtime === "codex"
          ? { CODEX_HOME: dir }
          : {
              CLAUDE_CONFIG_DIR: dir,
              DISABLE_AUTOUPDATER: "1",
              DISABLE_TELEMETRY: "1",
            }),
      },
    };
  }

  async function check(profile: Profile, bin: string, signal?: AbortSignal) {
    const opts = await options(profile, signal);
    return profile.runtime === "codex"
      ? checkCodex(bin, opts)
      : checkClaude(bin, opts, credentials);
  }

  return {
    detect: detectRuntime,
    async signIn(profile, bin, login) {
      const opts = {
        ...(await options(profile, login.signal)),
        timeout: 5 * 60 * 1000,
      };
      if (profile.runtime === "codex") await loginCodex(bin, opts);
      else
        await loginClaude(
          bin,
          opts,
          login,
          credentials,
          join(helpers, "runtime-pty"),
          dialogExecutable,
        );
      login.verifying();
      return check(profile, bin, login.signal);
    },
    check,
    async chatEnvironment(profile) {
      const opts = await options(profile);
      if (profile.runtime === "codex") return opts.env;
      const token = await credentials.read(opts.cwd);
      if (!token) return undefined;
      return { ...opts.env, CLAUDE_CODE_OAUTH_TOKEN: token };
    },
    async title(profile, bin, message, signal) {
      if (profile.runtime !== "claude") return undefined;
      const opts = await options(profile, signal);
      const token = await credentials.read(opts.cwd);
      if (!token) return undefined;
      return claudeTitle(
        bin,
        { ...opts, env: { ...opts.env, CLAUDE_CODE_OAUTH_TOKEN: token } },
        message,
      );
    },
    async clear(profile) {
      await rm(home(profile), { recursive: true, force: true });
    },
  };
}
