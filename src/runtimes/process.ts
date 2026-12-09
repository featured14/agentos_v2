import { spawn } from "node:child_process";
import { signalGroup } from "../core/process-group";

export type ProcessOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeout?: number;
};

export function session<T>(
  bin: string,
  args: string[],
  options: ProcessOptions,
  run: (io: {
    write(input: string): void;
    end(input?: string): void;
    finish(value: T): void;
    fail(): void;
    stdout(callback: (chunk: string) => void): void;
    close(callback: (code: number | null) => void): void;
  }) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let outcome: { value: T } | null | undefined;
    let ended = false;
    let bytes = 0;
    let onData: ((chunk: string) => void) | undefined;
    let onClose: ((code: number | null) => void) | undefined;
    const stop = () => {
      if (ended) return;
      ended = true;
      if (child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
    };
    const fail = () => {
      outcome = null;
      stop();
    };
    const timer = setTimeout(fail, options.timeout ?? 20000);
    options.signal?.addEventListener("abort", fail, { once: true });
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (ended) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > 2 * 1024 * 1024) return fail();
      try {
        onData?.(chunk);
      } catch {
        fail();
      }
    });
    child.once("error", fail);
    child.once("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", fail);
      try {
        if (outcome === undefined) onClose?.(code);
      } catch {
        outcome = null;
      }
      stop();
      if (outcome) resolve(outcome.value);
      else reject(new Error("Runtime command did not complete successfully."));
    });
    try {
      run({
        write: (input) => {
          if (!ended) child.stdin.write(input);
        },
        end: (input) => child.stdin.end(input),
        finish: (value) => {
          outcome = { value };
          stop();
        },
        fail,
        stdout: (callback) => {
          onData = callback;
        },
        close: (callback) => {
          onClose = callback;
        },
      });
    } catch {
      fail();
    }
  });
}

export function command(
  bin: string,
  args: string[],
  options: ProcessOptions,
  input?: string,
) {
  return session<{ code: number | null; output: string }>(
    bin,
    args,
    options,
    ({ end, stdout, close, finish }) => {
      let output = "";
      stdout((chunk) => {
        output += chunk;
      });
      close((code) => finish({ code, output }));
      end(input);
    },
  );
}
