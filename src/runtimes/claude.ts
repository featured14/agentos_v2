import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { browserCode } from "./dialog";
import { claudeCatalog, jsonLines } from "./models";
import { command, session, type ProcessOptions } from "./process";
import type { Checked, Login } from "./provider";
import type { Credentials } from "./credentials";

const disconnected: Checked = {
  status: "needs-sign-in",
  identity: null,
  plan: null,
};

const authStatus = z.object({
  loggedIn: z.literal(true),
  email: z.string().email().max(254).nullish().catch(null),
  subscriptionType: z
    .string()
    .regex(/^[\w -]{1,80}$/)
    .nullish()
    .catch(null),
});

const claudeFlags = [
  "--print",
  "--output-format",
  "stream-json",
  "--verbose",
  "--setting-sources",
  "",
  "--no-session-persistence",
];

export async function checkClaude(
  bin: string,
  opts: ProcessOptions,
  credentials: Credentials,
): Promise<Checked> {
  const token = await credentials.read(opts.cwd);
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
  if (!checked.identity || !checked.plan) {
    try {
      const status = await command(
        bin,
        ["auth", "status", "--json"],
        authorized,
      );
      if (status.code === 0) {
        const info = authStatus.safeParse(JSON.parse(status.output));
        if (info.success) {
          checked.identity ??= info.data.email ?? null;
          checked.plan ??= info.data.subscriptionType ?? null;
        }
      }
    } catch {
      /* Auth status is optional metadata, not proof that the token works. */
    }
  }
  return checked;
}

export async function loginClaude(
  bin: string,
  opts: ProcessOptions,
  login: Login,
  credentials: Credentials,
  pty: string,
  dialogExecutable?: string,
) {
  await credentials.requireEncryption();
  const promptLifetime = new AbortController();
  const promptSignal = AbortSignal.any([login.signal, promptLifetime.signal]);
  const token = await session<string>(
    pty,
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
              const code = await browserCode(
                { ...opts, signal: promptSignal },
                dialogExecutable,
              );
              if (code) write(code + "\r");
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

  login.signal.throwIfAborted();
  await credentials.write(opts.cwd, token);
}
