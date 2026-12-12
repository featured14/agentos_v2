import { randomUUID } from "node:crypto";
import { z } from "zod";

const base = { version: z.literal(1) };
const rpc = { ...base, id: z.uuid() };
const envelope = z.discriminatedUnion("kind", [
  z.strictObject({ ...rpc, kind: z.literal("request"), data: z.unknown() }),
  z.strictObject({ ...rpc, kind: z.literal("reply"), data: z.unknown() }),
  z.strictObject({
    ...rpc,
    kind: z.literal("error"),
    message: z.string().max(200),
  }),
  z.strictObject({ ...base, kind: z.literal("event"), data: z.unknown() }),
  z.strictObject({ ...rpc, kind: z.literal("ping") }),
  z.strictObject({ ...rpc, kind: z.literal("pong") }),
]);
type Frame = z.infer<typeof envelope>;
type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

/**
 * One side of a private duplex connection. `Request`, `Reply` and `Event` are
 * what this side calls, receives in reply and emits. By default the peer uses
 * the same request and reply types; pass `inboundSchema` when the peer's
 * requests differ (for example an agent host calling back into the kernel).
 */
export class Bus<
  Request,
  Reply,
  Event,
  Inbound = Request,
  InboundReply = Reply,
> {
  private pending = new Map<string, Pending<Reply>>();
  private probes = new Map<string, Pending<void>>();
  private closed = false;
  onRequest?: (request: Inbound) => InboundReply | Promise<InboundReply>;
  onEvent?: (event: Event) => void;
  private inboundSchema: z.ZodType<Inbound>;

  constructor(
    private send: (frame: Frame) => void,
    requestSchema: z.ZodType<Request>,
    private replySchema: z.ZodType<Reply>,
    private eventSchema: z.ZodType<Event>,
    inboundSchema?: z.ZodType<Inbound>,
  ) {
    this.inboundSchema =
      inboundSchema ?? (requestSchema as unknown as z.ZodType<Inbound>);
  }

  call(data: Request, timeoutMs: number | null = 3000): Promise<Reply> {
    if (this.closed || this.pending.size >= 64)
      return Promise.reject(new Error("Bus unavailable"));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.pending.delete(id);
      };
      const fail = (error: Error) => {
        finish();
        reject(error);
      };
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => fail(new Error("Request timed out")), timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          finish();
          resolve(value);
        },
        reject: fail,
      });
      try {
        this.send({ version: 1, kind: "request", id, data });
      } catch {
        fail(new Error("Request could not be sent"));
      }
    });
  }

  emit(data: Event): void {
    if (!this.closed) this.send({ version: 1, kind: "event", data });
  }

  /** Liveness of the peer's event loop, independent of application requests. */
  ping(timeoutMs: number): Promise<void> {
    if (this.closed || this.probes.size)
      return Promise.reject(new Error("Bus unavailable"));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.probes.delete(id);
      };
      const fail = (error: Error) => {
        finish();
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new Error("Heartbeat timed out")),
        timeoutMs,
      );
      this.probes.set(id, {
        resolve: () => {
          finish();
          resolve();
        },
        reject: fail,
      });
      try {
        this.send({ version: 1, kind: "ping", id });
      } catch {
        fail(new Error("Heartbeat could not be sent"));
      }
    });
  }

  async receive(raw: unknown): Promise<void> {
    if (this.closed) return;
    const parsed = envelope.safeParse(raw);
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.kind === "ping") {
      this.send({ version: 1, kind: "pong", id: frame.id });
    } else if (frame.kind === "pong") {
      this.probes.get(frame.id)?.resolve();
    } else if (frame.kind === "event") {
      const event = this.eventSchema.safeParse(frame.data);
      if (event.success) this.onEvent?.(event.data);
    } else if (frame.kind === "request") {
      const request = this.inboundSchema.safeParse(frame.data);
      try {
        if (!request.success || !this.onRequest)
          throw new Error("Invalid request");
        const data = await this.onRequest(request.data);
        if (!this.closed)
          this.send({ version: 1, kind: "reply", id: frame.id, data });
      } catch {
        if (!this.closed)
          this.send({
            version: 1,
            kind: "error",
            id: frame.id,
            message: "Request rejected",
          });
      }
    } else {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      if (frame.kind === "error") pending.reject(new Error(frame.message));
      else {
        const reply = this.replySchema.safeParse(frame.data);
        if (reply.success) pending.resolve(reply.data);
        else pending.reject(new Error("Invalid reply"));
      }
    }
  }

  close(): void {
    this.closed = true;
    for (const pending of this.pending.values())
      pending.reject(new Error("Peer disconnected"));
    for (const probe of this.probes.values())
      probe.reject(new Error("Peer disconnected"));
  }
}
