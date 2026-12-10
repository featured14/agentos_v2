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

const profileSchema = z.object({
  account: z.object({ email: z.string().min(1).max(320) }),
  organization: z.object({
    organization_type: z
      .enum(["claude_max", "claude_pro", "claude_enterprise", "claude_team"])
      .nullish()
      .catch(null),
  }),
});
const profileLimit = 64 * 1024;

async function oauthProfile(token: string, parentSignal?: AbortSignal) {
  const request = new AbortController();
  const timeout = AbortSignal.timeout(10_000);
  const signal = AbortSignal.any([
    request.signal,
    timeout,
    ...(parentSignal ? [parentSignal] : []),
  ]);
  try {
    const response = await fetch(
      "https://api.anthropic.com/api/oauth/profile",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Cache-Control": "no-cache",
        },
        redirect: "error",
        signal,
      },
    );
    if (!response.ok || !response.body) return;
    if (Number(response.headers.get("content-length")) > profileLimit) return;

    const reader = response.body.getReader();
    const bytes = new Uint8Array(profileLimit);
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > profileLimit) return;
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }

    const profile = profileSchema.safeParse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, offset),
        ),
      ),
    );
    if (!profile.success) return;
    return {
      identity: profile.data.account.email,
      plan:
        profile.data.organization.organization_type?.slice("claude_".length) ??
        null,
    };
  } catch {
    // Profile access is optional and is not proof that the token works.
  } finally {
    request.abort();
  }
}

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
    const profile = await oauthProfile(token, opts.signal);
    checked.identity ??= profile?.identity ?? null;
    checked.plan ??= profile?.plan ?? null;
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
