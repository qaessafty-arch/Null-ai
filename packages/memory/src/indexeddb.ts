import type { MemoryInput, MemoryItem } from "@null/shared";
import { NullError, newId, nowIso } from "@null/shared/util";
import { type MemoryQuery, type MemoryStore, assertNoSecrets, matchesQuery } from "./memory.ts";

const STORE = "memories";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Browser-local memory (web/PWA mode). Data never leaves the browser. */
export class IndexedDbMemoryStore implements MemoryStore {
  private dbp: Promise<IDBDatabase> | undefined;

  constructor(
    private readonly name = "null-memory",
    private readonly factory: IDBFactory = globalThis.indexedDB,
  ) {}

  private db(): Promise<IDBDatabase> {
    this.dbp ??= new Promise((resolve, reject) => {
      if (!this.factory) return reject(new NullError("unsupported", "IndexedDB is not available in this browser.", 501));
      const open = this.factory.open(this.name, 1);
      open.onupgradeneeded = () => {
        const s = open.result.createObjectStore(STORE, { keyPath: "id" });
        s.createIndex("projectId", "projectId");
        s.createIndex("updatedAt", "updatedAt");
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    return this.dbp;
  }

  private async tx(mode: IDBTransactionMode) {
    return (await this.db()).transaction(STORE, mode).objectStore(STORE);
  }

  async add(input: MemoryInput, source: MemoryItem["source"]): Promise<MemoryItem> {
    assertNoSecrets(input.content);
    const now = nowIso();
    const item: MemoryItem = { id: newId("mem"), category: input.category, content: input.content.trim(), projectId: input.projectId ?? null, scope: "local", tags: input.tags ?? [], source, createdAt: now, updatedAt: now };
    await req((await this.tx("readwrite")).add(item));
    return item;
  }

  async update(id: string, patch: Partial<Pick<MemoryItem, "content" | "category" | "tags" | "projectId" | "scope">>): Promise<MemoryItem> {
    const cur = await this.get(id);
    if (!cur) throw new NullError("not_found", "Memory not found.", 404);
    if (patch.content !== undefined) assertNoSecrets(patch.content);
    const next: MemoryItem = { ...cur, ...patch, scope: "local", updatedAt: nowIso() };
    await req((await this.tx("readwrite")).put(next));
    return next;
  }

  async remove(id: string): Promise<void> {
    await req((await this.tx("readwrite")).delete(id));
  }

  async get(id: string): Promise<MemoryItem | undefined> {
    return (await req((await this.tx("readonly")).get(id))) as MemoryItem | undefined;
  }

  async list(q: MemoryQuery = {}): Promise<MemoryItem[]> {
    const all = (await req((await this.tx("readonly")).getAll())) as MemoryItem[];
    return all
      .filter((m) => matchesQuery(m, q))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, q.limit ?? 500);
  }

  async search(text: string, q: MemoryQuery = {}): Promise<MemoryItem[]> {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const items = await this.list({ ...q, limit: 10_000 });
    return items.filter((m) => words.every((w) => m.content.toLowerCase().includes(w) || m.tags.some((t) => t.toLowerCase().includes(w)))).slice(0, q.limit ?? 50);
  }

  async clear(q: { projectId?: string | null } = {}): Promise<number> {
    const items = await this.list({ limit: 100_000 });
    const targets = items.filter((m) => q.projectId === undefined || m.projectId === q.projectId);
    const store = await this.tx("readwrite");
    await Promise.all(targets.map((m) => req(store.delete(m.id))));
    return targets.length;
  }
}
