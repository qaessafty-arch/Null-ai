import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

describe("config", () => {
  it("binds to loopback with dev origins by default", () => {
    const c = loadConfig({});
    expect(c.host).toBe("127.0.0.1");
    expect(c.port).toBe(4317);
    expect(c.allowedOrigins).toContain("http://localhost:5173");
    expect(c.allowedOrigins).not.toContain("http://127.0.0.1:4317");
  });

  it("allows its own origin when it serves the web app (same-origin POSTs carry Origin)", () => {
    const c = loadConfig({ NULL_STATIC_DIR: "/tmp/web", NULL_PORT: "4400" });
    expect(c.allowedOrigins).toEqual(expect.arrayContaining(["http://127.0.0.1:4400", "http://localhost:4400"]));
  });

  it("falls back to safe defaults for invalid numbers", () => {
    const c = loadConfig({ NULL_PORT: "99999", NULL_RATE_LIMIT: "lots" });
    expect(c.port).toBe(4317);
    expect(c.rateLimitPerMinute).toBe(600);
  });
});

describe("rate limiting", () => {
  it("limits API calls but never the web app's static files", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { buildApp } = await import("./app.ts");
    const web = mkdtempSync(join(tmpdir(), "null-static-"));
    writeFileSync(join(web, "index.html"), "<!doctype html><title>NULL</title>");
    const config = { ...loadConfig({ NULL_DATA_DIR: join(web, "data"), NULL_API_TOKEN: "t".repeat(24), NULL_MASTER_KEY: "k", NULL_STATIC_DIR: web, NULL_RATE_LIMIT: "3" }) };
    const { app } = await buildApp(config, { dbPath: ":memory:" });
    try {
      for (let i = 0; i < 10; i++) expect((await app.inject({ url: "/" })).statusCode).toBe(200);
      const codes = [];
      for (let i = 0; i < 5; i++) codes.push((await app.inject({ url: "/api/info", headers: { authorization: `Bearer ${"t".repeat(24)}` } })).statusCode);
      expect(codes).toEqual([200, 200, 200, 429, 429]);
    } finally {
      await app.close();
    }
  });
});
