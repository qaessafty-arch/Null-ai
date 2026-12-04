import type { MemoryCategory, MemoryInput, MemoryItem, MemoryScope } from "@null/shared";
import { NullError, detectSecrets } from "@null/shared/util";

export interface MemoryQuery {
  category?: MemoryCategory;
  /** Project isolation: items of *this* project plus global (null) items. Never other projects. */
  projectId?: string | null;
  scope?: MemoryScope;
  limit?: number;
}

/** Same contract for SQLite (desktop/server) and IndexedDB (browser). */
export interface MemoryStore {
  add(input: MemoryInput, source: MemoryItem["source"]): Promise<MemoryItem>;
  update(id: string, patch: Partial<Pick<MemoryItem, "content" | "category" | "tags" | "projectId" | "scope">>): Promise<MemoryItem>;
  remove(id: string): Promise<void>;
  get(id: string): Promise<MemoryItem | undefined>;
  list(q?: MemoryQuery): Promise<MemoryItem[]>;
  search(text: string, q?: MemoryQuery): Promise<MemoryItem[]>;
  clear(q?: { projectId?: string | null }): Promise<number>;
}

/** Memory must never hold credentials. Reject instead of silently storing them. */
export function assertNoSecrets(content: string): void {
  const found = detectSecrets(content);
  if (found.length) {
    throw new NullError(
      "secret_detected",
      `This looks like it contains a secret (${found.join(", ")}). Secrets are never stored in memory — use Settings → Providers for API keys.`,
      422,
    );
  }
}

export function memoryExport(items: MemoryItem[]): string {
  return JSON.stringify({ format: "null-memory", version: 1, exportedAt: new Date().toISOString(), items }, null, 2);
}

export function matchesQuery(m: MemoryItem, q: MemoryQuery = {}): boolean {
  if (q.category && m.category !== q.category) return false;
  if (q.scope && m.scope !== q.scope) return false;
  if (q.projectId !== undefined) {
    if (q.projectId === null ? m.projectId !== null : m.projectId !== null && m.projectId !== q.projectId) return false;
  }
  return true;
}
