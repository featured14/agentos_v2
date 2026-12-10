import { createInterface } from "node:readline";

async function run() {
  const url = process.env.AGENTOS_MEMORY_URL;
  const token = process.env.AGENTOS_MEMORY_TOKEN;
  if (
    !url ||
    !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url) ||
    !token ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    process.exit(1);
  for await (const line of createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })) {
    if (Buffer.byteLength(line) > 65_536) break;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: line,
        redirect: "error",
        signal: AbortSignal.timeout(35_000),
      });
      if (response.status === 200)
        process.stdout.write((await response.text()) + "\n");
      else if (response.status !== 204) break;
    } catch {
      break;
    }
  }
}
void run();
