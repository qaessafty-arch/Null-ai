import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import { NullError } from "@null/shared";

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new NullError("invalid_request", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), 422);
  }
  return r.data;
}

/** Open a Server-Sent Events stream on a raw reply. Returns a sender and a close function. */
export function openSse(req: FastifyRequest, reply: FastifyReply, origin: string | undefined) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...(origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {}),
  });
  let closed = false;
  const controller = new AbortController();
  req.raw.on("close", () => {
    closed = true;
    controller.abort();
  });
  const heartbeat = setInterval(() => !closed && res.write(": ping\n\n"), 15_000);
  return {
    signal: controller.signal,
    send(event: unknown, name?: string) {
      if (closed) return;
      res.write(`${name ? `event: ${name}\n` : ""}data: ${JSON.stringify(event)}\n\n`);
    },
    close() {
      clearInterval(heartbeat);
      if (!closed) res.end();
      closed = true;
    },
    onClose(fn: () => void) {
      req.raw.on("close", () => {
        clearInterval(heartbeat);
        fn();
      });
    },
  };
}
