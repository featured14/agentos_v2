import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { detectRuntime, searchPaths } from "../main/runtime-checks";
import type {
  Account,
  Detection,
  ModelInfo,
  RuntimeId,
} from "../shared/runtimes";
import { claudeCatalog, codexCatalog, jsonLines } from "./models";
import { command, session } from "./process";

type Profile = Pick<Account, "id" | "runtime">;
export type Checked = Pick<Account, "identity" | "plan" | "status"> & {
  models?: ModelInfo[];
};
type Login = {
  signal: AbortSignal;
  waitForCode(submit: () => Promise<void>): void;
  verifying(): void;
};
export interface RuntimeProvider {
  detect(runtime: RuntimeId): Promise<Detection>;
  signIn(profile: Profile, bin: string, login: Login): Promise<Checked>;
  check(profile: Profile, bin: string, signal?: AbortSignal): Promise<Checked>;
  clear(profile: Profile): Promise<void>;
}
export interface Keychain {
  read(id: string): Promise<string | null>;
  write(id: string, token: string): Promise<void>;
  delete(id: string): Promise<void>;
}

const disconnected: Checked = {
  status: "needs-sign-in",
  identity: null,
  plan: null,
};
const accountReply = z.object({
  account: z
    .object({
      type: z.string(),
      email: z.string().email().max(254).nullish(),
      planType: z
        .string()
        .regex(/^[\w -]{1,80}$/)
        .nullish(),
    })
    .nullable(),
});

export function provider(
  data: string,
  helpers: string,
  keychain: Keychain,
): RuntimeProvider {
  const root = join(data, "runtime-accounts");
  const home = ({ runtime, id }: Profile) => join(root, runtime, id);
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
  const codexConfig = [
    "-c",
    'cli_auth_credentials_store="file"',
    "-c",
    "analytics.enabled=false",
    "-c",
    "feedback.enabled=false",
  ];
  const claudeFlags = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "",
    "--no-session-persistence",
  ];

  async function check(
    profile: Profile,
    bin: string,
    signal?: AbortSignal,
  ): Promise<Checked> {
    const opts = await options(profile, signal);
    if (profile.runtime === "codex") {
      return session<Checked>(
        bin,
        ["app-server", ...codexConfig],
        opts,
        ({ write, stdout, finish, fail }) => {
          let id = 1;
          let account: Checked | undefined;
          const models: (ModelInfo & { isDefault: boolean })[] = [];
          const send = (method: string, params: object) =>
            write(JSON.stringify({ id, method, params }) + "\n");
          stdout(
            jsonLines((message) => {
              if (message.id !== id) return;
              if (!message.result) {
                if (account) finish(account);
                else fail();
                return;
              }
              if (id === 1) {
                write('{"method":"initialized"}\n');
                id++;
                send("account/read", { refreshToken: true });
              } else if (id === 2) {
                const { account: info } = accountReply.parse(message.result);
                if (info?.type !== "chatgpt") return finish(disconnected);
                account = {
                  status: "connected",
                  identity: info.email ?? null,
                  plan: info.planType ?? null,
                };
                id++;
                send("model/list", { limit: 100 });
              } else if (account) {
                try {
                  const page = codexCatalog(message.result);
                  models.push(...page.models);
                  if (page.nextCursor && id < 8 && models.length < 500) {
                    id++;
                    send("model/list", { cursor: page.nextCursor, limit: 100 });
                  } else if (page.nextCursor || models.length > 500)
                    finish(account);
                  else
                    finish({
                      ...account,
                      models: [
                        ...new Map(
                          models
                            .sort(
                              (a, b) =>
                                Number(b.isDefault) - Number(a.isDefault),
                            )
                            .map(({ id, label, efforts, defaultEffort }) => [
                              id,
                              { id, label, efforts, defaultEffort },
                            ]),
                        ).values(),
                      ],
                    });
                } catch {
                  finish(account);
                }
              }
            }),
          );
          send("initialize", {
            clientInfo: { name: "agentos", version: "2" },
            capabilities: null,
          });
        },
      );
    }
    const token = await keychain.read(profile.id);
    if (!token) return disconnected;
    const authorized = {
      ...opts,
      env: { ...opts.env, CLAUDE_CODE_OAUTH_TOKEN: token },
    };
    const validated = await command(
      bin,
      [
        ...claudeFlags,
        "--model",
        "haiku",
        "--tools",
        "",
        "--max-turns",
        "1",
        "Reply with OK.",
      ],
      authorized,
    );
    let valid = false;
    let refused = false;
    jsonLines((message) => {
      if (
        message.type === "result" &&
        message.subtype === "success" &&
        message.is_error === false
      )
        valid = true;
      if (
        message.type === "assistant" &&
        (message.error === "authentication_failed" ||
          message.error === "oauth_org_not_allowed")
      )
        refused = true;
    })(validated.output + "\n");
    if (refused) return disconnected;
    if (validated.code !== 0 || !valid)
      throw new Error("Claude token verification failed.");
    const checked: Checked = {
      status: "connected",
      identity: null,
      plan: null,
    };
    try {
      const catalog = await command(
        bin,
        [...claudeFlags, "--input-format", "stream-json"],
        authorized,
        JSON.stringify({
          type: "control_request",
          request_id: "models",
          request: { subtype: "initialize" },
        }) + "\n",
      );
      if (catalog.code === 0)
        jsonLines((message) => {
          if (message.type === "control_response")
            Object.assign(checked, claudeCatalog(message));
        })(catalog.output + "\n");
    } catch {
      /* The account is verified even when its model catalog is unavailable. */
    }
    return checked;
  }

  return {
    detect: detectRuntime,
    async signIn(profile, bin, login) {
      const opts = {
        ...(await options(profile, login.signal)),
        timeout: 5 * 60 * 1000,
      };
      if (profile.runtime === "codex") {
        const result = await command(bin, [...codexConfig, "login"], opts);
        if (result.code !== 0)
          throw new Error("Codex sign-in did not complete.");
      } else {
        if (process.platform !== "darwin")
          throw new Error("Claude sign-in requires macOS Keychain.");
        const promptLifetime = new AbortController();
        const promptSignal = AbortSignal.any([
          login.signal,
          promptLifetime.signal,
        ]);
        const token = await session<string>(
          join(helpers, "runtime-pty"),
          [bin, "setup-token"],
          { ...opts, env: { ...opts.env, TERM: "xterm-256color" } },
          ({ write, stdout, close, finish }) => {
            let output = "";
            let waiting = false;
            let asking = false;
            stdout((chunk) => {
              output = (output + chunk).slice(-65536);
              const plain = stripVTControlCharacters(output);
              const complete = plain.match(
                /\b(sk-ant-oat01-[\w-]{30,4090})\s+[\s\S]*Store this token securely/,
              );
              if (complete?.[1]) return finish(complete[1]);
              if (!waiting && /Paste code here/i.test(plain)) {
                waiting = true;
                login.waitForCode(async () => {
                  if (asking) return;
                  asking = true;
                  try {
                    const input = await command(
                      "/usr/bin/osascript",
                      [
                        "-e",
                        'text returned of (display dialog "Paste the Claude browser verification code." default answer "" with hidden answer buttons {"Cancel", "Submit"} default button "Submit" cancel button "Cancel")',
                      ],
                      { ...opts, signal: promptSignal },
                    );
                    const code = input.output.trim();
                    if (input.code === 0 && /^[\w.%+/#=:-]{4,4096}$/.test(code))
                      write(code + "\r");
                  } catch {
                    // The prompt may close when the login finishes or is canceled.
                  } finally {
                    asking = false;
                  }
                });
              }
            });
            close((code) => {
              const match = stripVTControlCharacters(output).match(
                /\bsk-ant-oat01-[\w-]{30,4090}/,
              );
              if (code === 0 && match?.[0]) finish(match[0]);
            });
          },
        ).finally(() => promptLifetime.abort());
        login.verifying();
        login.signal.throwIfAborted();
        await keychain.write(profile.id, token);
      }
      login.verifying();
      return check(profile, bin, login.signal);
    },
    async check(profile, bin, signal) {
      return check(profile, bin, signal);
    },
    async clear(profile) {
      if (profile.runtime === "claude") await keychain.delete(profile.id);
      await rm(home(profile), { recursive: true, force: true });
    },
  };
}

export function macKeychain(helper: string, cwd: string): Keychain {
  async function invoke(op: string, id: string, input?: string) {
    const result = await command(
      helper,
      [op, "agentos.v2.runtime.claude." + id],
      {
        cwd,
        env: { HOME: cwd, PATH: "/usr/bin:/bin" },
      },
      input,
    );
    if (op === "read" && result.code === 2) return null;
    if (result.code !== 0) throw new Error("macOS Keychain is unavailable.");
    return result.output;
  }
  return {
    read: (id) => invoke("read", id),
    write: async (id, token) => {
      await invoke("write", id, token);
    },
    delete: async (id) => {
      await invoke("delete", id);
    },
  };
}
