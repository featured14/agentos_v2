import { Readable } from "node:stream";
import type { ClientRequest, ClientRequestConstructorOptions } from "electron";
import { releaseUrl, type Fetch } from "../runtimes/managed/catalog";

export function runtimeRequest(
  createRequest: (options: ClientRequestConstructorOptions) => ClientRequest,
): Fetch {
  return (url, init, allowedHosts) =>
    new Promise((resolve, reject) => {
      const { signal, method } = init;
      signal?.throwIfAborted();
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const request = createRequest({
        url: releaseUrl(url, allowedHosts).href,
        method,
        headers,
        credentials: "omit",
        redirect: "manual",
      });
      const abort = () => {
        reject(signal?.reason);
        request.abort();
      };
      const detachAbort = () => signal?.removeEventListener("abort", abort);
      signal?.addEventListener("abort", abort, { once: true });
      request.on("error", (error) => {
        detachAbort();
        reject(error);
      });
      let redirects = 0;
      request.on("redirect", (_status, _method, next) => {
        try {
          if (++redirects >= 5)
            throw new Error("Too many runtime release redirects.");
          releaseUrl(next, allowedHosts);
          request.followRedirect();
        } catch (error) {
          detachAbort();
          reject(error);
          request.abort();
        }
      });
      request.once("response", (response) => {
        try {
          const { statusCode: status } = response;
          const headers = new Headers();
          for (const [name, values] of Object.entries(response.headers))
            for (const value of [values].flat()) headers.append(name, value);
          // Electron's IncomingMessage extends Readable at runtime.
          if (!(response instanceof Readable))
            throw new Error(
              "Runtime release response is not a readable stream.",
            );
          response.once("close", () => {
            detachAbort();
            if (!response.readableEnded && !signal?.aborted) request.abort();
          });
          if (method === "HEAD" || [204, 205, 304].includes(status)) {
            response.on("error", reject);
            response.resume();
            resolve(new Response(null, { status, headers }));
            return;
          }
          response.once("aborted", () =>
            response.destroy(new Error("Runtime release request was aborted.")),
          );
          // @types/node and the Fetch types declare compatible web streams
          // with different iterator signatures.
          const body = Readable.toWeb(response, {
            strategy: { size: (chunk: Buffer) => chunk.byteLength },
          }) as unknown as Response["body"];
          resolve(new Response(body, { status, headers }));
        } catch (error) {
          detachAbort();
          reject(error);
          request.abort();
        }
      });
      request.end();
    });
}
