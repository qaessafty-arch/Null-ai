import { afterEach, describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore, ftsQuery } from "./sqlite.ts";
import { IndexedDbMemoryStore, memoryExport, type MemoryStore } from "./index.ts";

const stores: SqliteStore[] = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));
function sqlite() {
  const s = new SqliteStore(":memory:");
  stores.push(s);
  return s;
}

function contract(name: string, make: () => { store: MemoryStore; projectA: string; projectB: string }) {
  describe(`${name} MemoryStore contract`, () => {
    it("adds, edits, searches and deletes", async () => {
      const { store } = make();
      const m = await store.add({ category: "preference", content: "Prefers TypeScript strict mode", projectId: null, scope: "local", tags: ["lang"] }, "user");
      expect((await store.search("typescript")).map((x) => x.id)).toContain(m.id);
      const u = await store.update(m.id, { content: "Prefers Rust for systems work" });
      expect(u.content).toMatch(/Rust/);
      expect(await store.search("typescript")).toHaveLength(0);
      expect((await store.search("rust")).map((x) => x.id)).toEqual([m.id]);
      await store.remove(m.id);
      expect(await store.get(m.id)).toBeUndefined();
    });

    it("refuses to store secrets", async () => {
      const { store } = make();
      await expect(store.add({ category: "preference", content: "my key is sk-abcdefghijklmnopqrstuvwxyz12", projectId: null, scope: "local", tags: [] }, "model")).rejects.toMatchObject({ code: "secret_detected" });
      const ok = await store.add({ category: "preference", content: "harmless", projectId: null, scope: "local", tags: [] }, "user");
      await expect(store.update(ok.id, { content: "password: hunter2222" })).rejects.toMatchObject({ code: "secret_detected" });
    });

    it("isolates projects", async () => {
      const { store, projectA, projectB } = make();
      await store.add({ category: "project", content: "alpha uses postgres", projectId: projectA, scope: "local", tags: [] }, "user");
      await store.add({ category: "project", content: "beta uses mongo", projectId: projectB, scope: "local", tags: [] }, "user");
      await store.add({ category: "preference", content: "global uses tabs", projectId: null, scope: "local", tags: [] }, "user");
      const a = (await store.list({ projectId: projectA })).map((m) => m.content).sort();
      expect(a).toEqual(["alpha uses postgres", "global uses tabs"]);
      expect((await store.search("uses", { projectId: projectB })).map((m) => m.content).sort()).toEqual(["beta uses mongo", "global uses tabs"]);
      expect(await store.clear({ projectId: projectA })).toBe(1);
      expect(await store.list()).toHaveLength(2);
    });
  });
}

contract("SQLite", () => {
  const s = sqlite();
  return { store: s.memory, projectA: s.createProject({ name: "A", path: null, description: "", repoUrl: null }).id, projectB: s.createProject({ name: "B", path: null, description: "", repoUrl: null }).id };
});

let idbCounter = 0;
contract("IndexedDB", () => ({ store: new IndexedDbMemoryStore(`test-${idbCounter++}`), projectA: "pa", projectB: "pb" }));

describe("SqliteStore", () => {
  it("migrations are idempotent and versioned", () => {
    const s = sqlite();
    expect(s.schemaVersion()).toBe(1);
    expect(s.migrate()).toEqual([]);
  });

  it("stores conversations and full-text searches messages", () => {
    const s = sqlite();
    const c = s.createConversation("Setup");
    s.addMessage({ conversationId: c.id, role: "user", content: "How do I configure Ollama on Windows?", providerId: null, model: null, promptTokens: null, completionTokens: null });
    s.addMessage({ conversationId: c.id, role: "assistant", content: "Install it and run ollama serve.", providerId: "ollama", model: "llama3.2", promptTokens: 10, completionTokens: 8 });
    expect(s.listMessages(c.id).map((m) => m.role)).toEqual(["user", "assistant"]);
    const hits = s.searchConversations("ollama windows");
    expect(hits[0]!.id).toBe(c.id);
    expect(hits[0]!.snippet).toContain("[");
    expect(s.searchConversations('"); DROP TABLE messages; --')).toEqual([]);
    s.deleteConversation(c.id);
    expect(s.listMessages(c.id)).toEqual([]);
  });

  it("persists settings, audit, usage and secrets ciphertext", () => {
    const s = sqlite();
    expect(s.getSetting("x", 1)).toBe(1);
    s.setSetting("x", { a: 2 });
    expect(s.getSetting("x", null)).toEqual({ a: 2 });
    s.appendAudit({ id: "a1", at: "2026-01-01T00:00:00Z", kind: "k", actor: "user", summary: "s", data: { q: 1 } });
    expect(s.listAudit()[0]).toMatchObject({ id: "a1", data: { q: 1 } });
    s.recordUsage("p", "m", { promptTokens: 5, completionTokens: 2, error: false });
    s.recordUsage("p", "m", { promptTokens: 1, completionTokens: 1, error: true });
    expect(s.listUsage()[0]).toMatchObject({ requests: 1, errors: 1, promptTokens: 6 });
    s.setSecret("provider:x", "cipher");
    expect(s.getSecret("provider:x")).toBe("cipher");
  });

  it("stores workflows and runs", () => {
    const s = sqlite();
    const wf = s.createWorkflow({ name: "w", description: "", enabled: true, trigger: { type: "manual" }, steps: [{ id: "a", type: "delay", name: "d", ms: 1 }] });
    s.saveRun({ id: "r1", workflowId: wf.id, status: "running", trigger: "manual", startedAt: "2026-01-01", steps: [] });
    s.saveRun({ id: "r1", workflowId: wf.id, status: "succeeded", trigger: "manual", startedAt: "2026-01-01", steps: [] });
    expect(s.listRuns(wf.id)).toEqual([expect.objectContaining({ status: "succeeded" })]);
  });

  it("backs up to a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "null-bk-"));
    try {
      const s = sqlite();
      s.createProject({ name: "P", path: null, description: "", repoUrl: null });
      const dest = join(dir, "backup.db");
      s.backup(dest);
      expect(existsSync(dest)).toBe(true);
      const restored = new SqliteStore(dest);
      expect(restored.listProjects().map((p) => p.name)).toEqual(["P"]);
      restored.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds safe FTS queries", () => {
    expect(ftsQuery("hello wor*ld OR x")).toBe('"hello"* "wor"* "ld"* "OR"* "x"*');
    expect(ftsQuery("!!!")).toBe("");
    expect(JSON.parse(memoryExport([])).format).toBe("null-memory");
  });
});
