import { afterEach, describe, expect, it } from "vitest";
import { explainUnreachable, readSse } from "./api.ts";
import { loadConnection, saveConnection } from "./connection.ts";
import { ago, bytes, duration, greeting } from "./format.ts";
import { navigate, ROUTES } from "./router.ts";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

describe("format", () => {
  it("formats bytes and marks unknown values", () => {
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(5 * 1024 ** 3)).toBe("5.0 GB");
    expect(bytes(null)).toBe("—");
    expect(bytes(Number.NaN)).toBe("—");
  });
  it("formats durations and relative times", () => {
    expect(duration(59)).toBe("0m");
    expect(duration(3 * 3600 + 120)).toBe("3h 2m");
    expect(duration(2 * 86_400 + 3600)).toBe("2d 1h");
    expect(ago(new Date().toISOString())).toBe("just now");
    expect(ago(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5 min ago");
    expect(ago(undefined)).toBe("");
  });
  it("greets by time of day", () => {
    const at = (h: number) => new Date(2026, 0, 1, h);
    expect(greeting("", at(3))).toBe("Working late");
    expect(greeting("Ada", at(9))).toBe("Good morning, Ada");
    expect(greeting("", at(14))).toBe("Good afternoon");
    expect(greeting("", at(20))).toBe("Good evening");
  });
});

describe("router", () => {
  it("has the 11 sections and encodes params", () => {
    expect(ROUTES).toHaveLength(11);
    navigate("projects", "a b/c");
    expect(window.location.hash).toBe("#/projects/a%20b%2Fc");
  });
});

describe("readSse", () => {
  it("parses events split across chunks and skips malformed data", async () => {
    const events: [string, unknown][] = [];
    const body = streamOf(['event: delta\ndata: {"text":"Hel', 'lo"}\n\n', "event: bad\ndata: {not json\n\n", 'data: {"x":1}\n\n']);
    await readSse(body, (n, d) => events.push([n, d]), new AbortController().signal);
    expect(events).toEqual([
      ["delta", { text: "Hello" }],
      ["message", { x: 1 }],
    ]);
  });
  it("stops when aborted", async () => {
    const ac = new AbortController();
    const body = new ReadableStream<Uint8Array>({ start() {} }); // never closes
    const done = readSse(body, () => {}, ac.signal);
    ac.abort();
    await expect(done).resolves.toBeUndefined();
  });
});

describe("connection", () => {
  afterEach(() => localStorage.clear());
  it("round-trips through this browser's storage only", async () => {
    expect(await loadConnection()).toBeNull();
    saveConnection({ url: "http://127.0.0.1:4317", token: "t".repeat(24) });
    expect(await loadConnection()).toEqual({ url: "http://127.0.0.1:4317", token: "t".repeat(24) });
    saveConnection(null);
    expect(localStorage.getItem("null.connection")).toBeNull();
  });
  it("rejects incomplete or corrupt entries", async () => {
    localStorage.setItem("null.connection", JSON.stringify({ url: "http://x" }));
    expect(await loadConnection()).toBeNull();
    localStorage.setItem("null.connection", "{oops");
    expect(await loadConnection()).toBeNull();
  });
  it("asks the desktop shell when running inside Tauri", async () => {
    window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === "server_connection" ? { url: "http://127.0.0.1:5000", token: "desk" } : null) };
    try {
      expect(await loadConnection()).toEqual({ url: "http://127.0.0.1:5000", token: "desk" });
    } finally {
      delete window.__TAURI_INTERNALS__;
    }
  });
});

describe("explainUnreachable", () => {
  it("blames the origin when the server answers a no-cors probe", async () => {
    const probe = (async () => new Response(null)) as typeof fetch;
    const msg = await explainUnreachable("http://127.0.0.1:4317/", "https://null.example", probe);
    expect(msg).toContain("doesn't accept requests from this page (https://null.example)");
    expect(msg).toContain("NULL_ALLOWED_ORIGINS");
  });
  it("says the server is down when the probe fails too", async () => {
    const probe = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    expect(await explainUnreachable("http://127.0.0.1:4317", "http://localhost:5173", probe)).toBe("Cannot reach the NULL server. Is it running?");
  });
});
