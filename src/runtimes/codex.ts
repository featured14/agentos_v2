import { disableCodexUpdates } from "./managed/manifest";
import { codexReadings } from "../usage/readings";
import type { Quota } from "../shared/usage";
import { z } from "zod";
import type { ModelInfo } from "../shared/runtimes";
import { codexCatalog, jsonLines } from "./models";
import { command, session, type ProcessOptions } from "./process";
import type { Checked } from "./provider";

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

const codexConfig = [
  "-c",
  'cli_auth_credentials_store="file"',
  "-c",
  "analytics.enabled=false",
  ...disableCodexUpdates,
  "-c",
  "feedback.enabled=false",
];

export async function loginCodex(bin: string, opts: ProcessOptions) {
  const result = await command(bin, [...codexConfig, "login"], opts);
  if (result.code !== 0) throw new Error("Codex sign-in did not complete.");
}

export function checkCodex(bin: string, opts: ProcessOptions) {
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
                          (a, b) => Number(b.isDefault) - Number(a.isDefault),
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

export function readCodexUsage(bin: string, opts: ProcessOptions) {
  return session<Quota[] | "unlimited">(
    bin,
    ["app-server", ...codexConfig],
    { ...opts, timeout: 10_000 },
    ({ write, stdout, finish, fail }) => {
      stdout(
        jsonLines((message) => {
          if (message.id === 1) {
            if (!message.result) return fail();
            write('{"method":"initialized"}\n');
            write(
              '{"id":2,"method":"account/rateLimits/read","params":{"excludeResetCreditDetails":true}}\n',
            );
          } else if (message.id === 2) {
            if (!message.result) return fail();
            finish(codexReadings(message.result, Date.now()));
          }
        }),
      );
      write(
        JSON.stringify({
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "agentos", version: "2" },
            capabilities: null,
          },
        }) + "\n",
      );
    },
  );
}
