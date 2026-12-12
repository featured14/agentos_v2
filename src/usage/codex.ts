import { disableCodexUpdates } from "../runtimes/managed/manifest";
import { session, type ProcessOptions } from "../runtimes/process";
import { jsonLines } from "../runtimes/models";
import { codexReadings } from "./readings";
import type { Quota } from "../shared/usage";

const codexConfig = [
  "-c",
  'cli_auth_credentials_store="file"',
  "-c",
  "analytics.enabled=false",
  ...disableCodexUpdates,
  "-c",
  "feedback.enabled=false",
];

export function readCodexUsage(
  bin: string,
  opts: ProcessOptions,
  launch: (args: string[]) => { bin: string; args: string[] },
) {
  const command = launch(["app-server", ...codexConfig]);
  return session<Quota[] | "unlimited">(
    command.bin,
    command.args,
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
