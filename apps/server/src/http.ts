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
/** `origin` has already been checked against the allowlist by the onRequest hook. */
export function openSse(_req: FastifyRequest, reply: FastifyReply, origin: string | undefined) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...(origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {}),
  });
  res.flushHeaders();
  // Watch the *response*: in Node 22 the request emits "close" as soon as its body has been
  // read, which for a POST stream is immediately, not when the client goes away.
  let closed = false;
  const controller = new AbortController();
  const closeHandlers: (() => void)[] = [];
  res.on("close", () => {
    closed = true;
    clearInterval(heartbeat);
    if (!res.writableFinished) controller.abort();
    for (const fn of closeHandlers) fn();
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
      if (!res.writableEnded) res.end();
      closed = true;
    },
    onClose(fn: () => void) {
      closeHandlers.push(fn);
    },
  };
}
