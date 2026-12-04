import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  AuditEntry,
  Conversation,
  MemoryInput,
  MemoryItem,
  Project,
  ProjectInput,
  StoredMessage,
  Workflow,
  WorkflowInput,
  WorkflowRun,
} from "@null/shared";
import { NullError, newId, nowIso } from "@null/shared";
import { type MemoryQuery, type MemoryStore, assertNoSecrets } from "./memory.ts";

type Row = Record<string, SQLInputValue>;

/** Ordered, append-only. Never edit a shipped migration: add a new one. */
export const MIGRATIONS: Array<{ version: number; name: string; sql: string }> = [
  {
    version: 1,
    name: "initial",
    sql: `
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT, description TEXT NOT NULL DEFAULT '',
        repo_url TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

      CREATE TABLE conversations (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX conversations_updated ON conversations(updated_at DESC);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL,
        provider_id TEXT, model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER);
      CREATE INDEX messages_conv ON messages(conversation_id, created_at);
      CREATE VIRTUAL TABLE messages_fts USING fts5(content, content='messages', content_rowid='rowid');
      CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content); END;
      CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.rowid, old.content); END;

      CREATE TABLE memories (
        id TEXT PRIMARY KEY, category TEXT NOT NULL, content TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, scope TEXT NOT NULL,
        tags TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX memories_project ON memories(project_id);
      CREATE VIRTUAL TABLE memories_fts USING fts5(content, content='memories', content_rowid='rowid');
      CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, content) VALUES (new.rowid, new.content); END;
      CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.rowid, old.content); END;
      CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
        INSERT INTO memories_fts(rowid, content) VALUES (new.rowid, new.content); END;

      CREATE TABLE workflows (id TEXT PRIMARY KEY, definition TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        status TEXT NOT NULL, data TEXT NOT NULL, started_at TEXT NOT NULL);
      CREATE INDEX workflow_runs_wf ON workflow_runs(workflow_id, started_at DESC);

      CREATE TABLE audit (id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, summary TEXT NOT NULL, data TEXT);
      CREATE INDEX audit_at ON audit(at DESC);

      CREATE TABLE usage (
        provider_id TEXT NOT NULL, model TEXT NOT NULL, day TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (provider_id, model, day));

      CREATE TABLE secrets (name TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, updated_at TEXT NOT NULL);
    `,
  },
];

export class SqliteStore {
  readonly db: DatabaseSync;
  readonly memory: MemoryStore;

  constructor(readonly path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
    this.memory = new SqliteMemoryStore(this.db);
  }

  migrate(): number[] {
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const applied = new Set((this.db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map((r) => r.version));
    const ran: number[] = [];
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(m.version, m.name, nowIso());
      });
      ran.push(m.version);
    }
    return ran;
  }

  schemaVersion(): number {
    const r = this.db.prepare("SELECT MAX(version) v FROM schema_migrations").get() as { v: number | null };
    return r.v ?? 0;
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  close() {
    this.db.close();
  }

  /** Consistent online snapshot. */
  backup(destPath: string) {
    this.db.prepare("VACUUM INTO ?").run(destPath);
  }

  /* ── settings ── */
  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : fallback;
  }
  setSetting(key: string, value: unknown) {
    this.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(value), nowIso());
  }

  /* ── secrets (ciphertext only; encryption lives in the server vault) ── */
  getSecret(name: string): string | undefined {
    return (this.db.prepare("SELECT ciphertext FROM secrets WHERE name = ?").get(name) as { ciphertext: string } | undefined)?.ciphertext;
  }
  setSecret(name: string, ciphertext: string) {
    this.db
      .prepare("INSERT INTO secrets (name, ciphertext, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at")
      .run(name, ciphertext, nowIso());
  }
  deleteSecret(name: string) {
    this.db.prepare("DELETE FROM secrets WHERE name = ?").run(name);
  }
  listSecretNames(): string[] {
    return (this.db.prepare("SELECT name FROM secrets").all() as Array<{ name: string }>).map((r) => r.name);
  }

  /* ── projects ── */
  createProject(input: ProjectInput): Project {
    const now = nowIso();
    const p: Project = { id: newId("prj"), name: input.name, path: input.path, description: input.description, repoUrl: input.repoUrl, createdAt: now, updatedAt: now };
    this.db.prepare("INSERT INTO projects (id, name, path, description, repo_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(p.id, p.name, p.path, p.description, p.repoUrl, now, now);
    return p;
  }
  updateProject(id: string, input: Partial<ProjectInput>): Project {
    const cur = this.getProject(id);
    if (!cur) throw new NullError("not_found", "Project not found.", 404);
    const next: Project = { ...cur, ...input, updatedAt: nowIso() } as Project;
    this.db.prepare("UPDATE projects SET name = ?, path = ?, description = ?, repo_url = ?, updated_at = ? WHERE id = ?").run(next.name, next.path, next.description, next.repoUrl, next.updatedAt, id);
    return next;
  }
  getProject(id: string): Project | undefined {
    const r = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Row | undefined;
    return r ? rowToProject(r) : undefined;
  }
  listProjects(): Project[] {
    return (this.db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as Row[]).map(rowToProject);
  }
  deleteProject(id: string) {
    this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  }

  /* ── conversations ── */
  createConversation(title: string, projectId: string | null = null): Conversation {
    const now = nowIso();
    const c: Conversation = { id: newId("cnv"), title: title.slice(0, 120) || "New conversation", projectId, createdAt: now, updatedAt: now };
    this.db.prepare("INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(c.id, c.title, projectId, now, now);
    return c;
  }
  getConversation(id: string): Conversation | undefined {
    const r = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    return r ? rowToConversation(r) : undefined;
  }
  listConversations(opts: { projectId?: string; limit?: number; offset?: number } = {}): Conversation[] {
    const rows = opts.projectId
      ? this.db.prepare("SELECT * FROM conversations WHERE project_id = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?").all(opts.projectId, opts.limit ?? 50, opts.offset ?? 0)
      : this.db.prepare("SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ? OFFSET ?").all(opts.limit ?? 50, opts.offset ?? 0);
    return (rows as Row[]).map(rowToConversation);
  }
  renameConversation(id: string, title: string) {
    this.db.prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?").run(title.slice(0, 120), nowIso(), id);
  }
  deleteConversation(id: string) {
    this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
  }
  deleteAllConversations(): number {
    return Number(this.db.prepare("DELETE FROM conversations").run().changes);
  }
  addMessage(m: Omit<StoredMessage, "id" | "createdAt">): StoredMessage {
    const msg: StoredMessage = { ...m, id: newId("msg"), createdAt: nowIso() };
    this.tx(() => {
      this.db
        .prepare("INSERT INTO messages (id, conversation_id, role, content, created_at, provider_id, model, prompt_tokens, completion_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(msg.id, msg.conversationId, msg.role, msg.content, msg.createdAt, msg.providerId, msg.model, msg.promptTokens, msg.completionTokens);
      this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(msg.createdAt, msg.conversationId);
    });
    return msg;
  }
  listMessages(conversationId: string): StoredMessage[] {
    return (this.db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid").all(conversationId) as Row[]).map(rowToMessage);
  }
  searchConversations(text: string, limit = 30): Array<Conversation & { snippet: string }> {
    const q = ftsQuery(text);
    if (!q) return [];
    const rows = this.db
      .prepare(
        `SELECT c.*, snippet(messages_fts, 0, '[', ']', '…', 12) AS snippet
         FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
         JOIN conversations c ON c.id = m.conversation_id
         WHERE messages_fts MATCH ? ORDER BY c.updated_at DESC, rank LIMIT ?`,
      )
      .all(q, limit * 5) as Row[];
    const seen = new Set<string>();
    const out: Array<Conversation & { snippet: string }> = [];
    for (const r of rows) {
      if (seen.has(String(r.id))) continue;
      seen.add(String(r.id));
      out.push({ ...rowToConversation(r), snippet: String(r.snippet) });
      if (out.length >= limit) break;
    }
    return out;
  }

  /* ── workflows ── */
  createWorkflow(input: WorkflowInput): Workflow {
    const now = nowIso();
    const wf: Workflow = { ...input, id: newId("wf"), createdAt: now, updatedAt: now };
    this.db.prepare("INSERT INTO workflows (id, definition, created_at, updated_at) VALUES (?, ?, ?, ?)").run(wf.id, JSON.stringify(wf), now, now);
    return wf;
  }
  updateWorkflow(id: string, input: WorkflowInput): Workflow {
    const cur = this.getWorkflow(id);
    if (!cur) throw new NullError("not_found", "Workflow not found.", 404);
    const wf: Workflow = { ...input, id, createdAt: cur.createdAt, updatedAt: nowIso() };
    this.db.prepare("UPDATE workflows SET definition = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(wf), wf.updatedAt, id);
    return wf;
  }
  getWorkflow(id: string): Workflow | undefined {
    const r = this.db.prepare("SELECT definition FROM workflows WHERE id = ?").get(id) as { definition: string } | undefined;
    return r ? (JSON.parse(r.definition) as Workflow) : undefined;
  }
  listWorkflows(): Workflow[] {
    return (this.db.prepare("SELECT definition FROM workflows ORDER BY updated_at DESC").all() as Array<{ definition: string }>).map((r) => JSON.parse(r.definition) as Workflow);
  }
  deleteWorkflow(id: string) {
    this.db.prepare("DELETE FROM workflows WHERE id = ?").run(id);
  }
  saveRun(run: WorkflowRun) {
    this.db
      .prepare("INSERT INTO workflow_runs (id, workflow_id, status, data, started_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data")
      .run(run.id, run.workflowId, run.status, JSON.stringify(run), run.startedAt);
  }
  listRuns(workflowId?: string, limit = 50): WorkflowRun[] {
    const rows = workflowId
      ? this.db.prepare("SELECT data FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT ?").all(workflowId, limit)
      : this.db.prepare("SELECT data FROM workflow_runs ORDER BY started_at DESC LIMIT ?").all(limit);
    return (rows as Array<{ data: string }>).map((r) => JSON.parse(r.data) as WorkflowRun);
  }

  /* ── audit ── */
  appendAudit(e: AuditEntry) {
    this.db.prepare("INSERT INTO audit (id, at, kind, actor, summary, data) VALUES (?, ?, ?, ?, ?, ?)").run(e.id, e.at, e.kind, e.actor, e.summary, e.data ? JSON.stringify(e.data) : null);
  }
  listAudit(opts: { limit?: number; before?: string } = {}): AuditEntry[] {
    const rows = opts.before
      ? this.db.prepare("SELECT * FROM audit WHERE at < ? ORDER BY at DESC LIMIT ?").all(opts.before, opts.limit ?? 100)
      : this.db.prepare("SELECT * FROM audit ORDER BY at DESC LIMIT ?").all(opts.limit ?? 100);
    return (rows as Row[]).map((r) => ({
      id: String(r.id),
      at: String(r.at),
      kind: String(r.kind),
      actor: String(r.actor) as AuditEntry["actor"],
      summary: String(r.summary),
      ...(r.data ? { data: JSON.parse(String(r.data)) as Record<string, unknown> } : {}),
    }));
  }
  pruneAudit(keep = 10_000): number {
    return Number(this.db.prepare("DELETE FROM audit WHERE id NOT IN (SELECT id FROM audit ORDER BY at DESC LIMIT ?)").run(keep).changes);
  }

  /* ── usage ── */
  recordUsage(providerId: string, model: string, d: { promptTokens: number; completionTokens: number; error: boolean }) {
    const day = nowIso().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO usage (provider_id, model, day, requests, errors, prompt_tokens, completion_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id, model, day) DO UPDATE SET requests = requests + excluded.requests, errors = errors + excluded.errors,
         prompt_tokens = prompt_tokens + excluded.prompt_tokens, completion_tokens = completion_tokens + excluded.completion_tokens`,
      )
      .run(providerId, model, day, d.error ? 0 : 1, d.error ? 1 : 0, d.promptTokens, d.completionTokens);
  }
  listUsage(days = 30) {
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    return this.db.prepare("SELECT provider_id AS providerId, model, day, requests, errors, prompt_tokens AS promptTokens, completion_tokens AS completionTokens FROM usage WHERE day >= ? ORDER BY day DESC").all(since) as Array<{
      providerId: string;
      model: string;
      day: string;
      requests: number;
      errors: number;
      promptTokens: number;
      completionTokens: number;
    }>;
  }
}

class SqliteMemoryStore implements MemoryStore {
  constructor(private db: DatabaseSync) {}

  async add(input: MemoryInput, source: MemoryItem["source"]): Promise<MemoryItem> {
    assertNoSecrets(input.content);
    const now = nowIso();
    const item: MemoryItem = { id: newId("mem"), category: input.category, content: input.content.trim(), projectId: input.projectId ?? null, scope: input.scope ?? "local", tags: input.tags ?? [], source, createdAt: now, updatedAt: now };
    this.db
      .prepare("INSERT INTO memories (id, category, content, project_id, scope, tags, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(item.id, item.category, item.content, item.projectId, item.scope, JSON.stringify(item.tags), item.source, now, now);
    return item;
  }

  async update(id: string, patch: Partial<Pick<MemoryItem, "content" | "category" | "tags" | "projectId" | "scope">>): Promise<MemoryItem> {
    const cur = await this.get(id);
    if (!cur) throw new NullError("not_found", "Memory not found.", 404);
    if (patch.content !== undefined) assertNoSecrets(patch.content);
    const next: MemoryItem = { ...cur, ...patch, updatedAt: nowIso() };
    this.db
      .prepare("UPDATE memories SET category = ?, content = ?, project_id = ?, scope = ?, tags = ?, updated_at = ? WHERE id = ?")
      .run(next.category, next.content, next.projectId, next.scope, JSON.stringify(next.tags), next.updatedAt, id);
    return next;
  }

  async remove(id: string): Promise<void> {
    this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
  }

  async get(id: string): Promise<MemoryItem | undefined> {
    const r = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) as Row | undefined;
    return r ? rowToMemory(r) : undefined;
  }

  async list(q: MemoryQuery = {}): Promise<MemoryItem[]> {
    const { where, params } = memoryWhere(q, "m");
    return (this.db.prepare(`SELECT m.* FROM memories m ${where} ORDER BY m.updated_at DESC LIMIT ?`).all(...params, q.limit ?? 500) as Row[]).map(rowToMemory);
  }

  async search(text: string, q: MemoryQuery = {}): Promise<MemoryItem[]> {
    const fts = ftsQuery(text);
    if (!fts) return this.list(q);
    const { where, params } = memoryWhere(q, "m");
    const sql = `SELECT m.* FROM memories_fts f JOIN memories m ON m.rowid = f.rowid ${where ? where + " AND" : "WHERE"} memories_fts MATCH ? ORDER BY rank LIMIT ?`;
    return (this.db.prepare(sql).all(...params, fts, q.limit ?? 50) as Row[]).map(rowToMemory);
  }

  async clear(q: { projectId?: string | null } = {}): Promise<number> {
    if (q.projectId === undefined) return Number(this.db.prepare("DELETE FROM memories").run().changes);
    if (q.projectId === null) return Number(this.db.prepare("DELETE FROM memories WHERE project_id IS NULL").run().changes);
    return Number(this.db.prepare("DELETE FROM memories WHERE project_id = ?").run(q.projectId).changes);
  }
}

function memoryWhere(q: MemoryQuery, alias: string): { where: string; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  if (q.category) {
    clauses.push(`${alias}.category = ?`);
    params.push(q.category);
  }
  if (q.scope) {
    clauses.push(`${alias}.scope = ?`);
    params.push(q.scope);
  }
  if (q.projectId === null) clauses.push(`${alias}.project_id IS NULL`);
  else if (q.projectId !== undefined) {
    clauses.push(`(${alias}.project_id IS NULL OR ${alias}.project_id = ?)`);
    params.push(q.projectId);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

/** Turn free text into a safe FTS5 query (prefix match on each word, no operators). */
export function ftsQuery(text: string): string {
  const words = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return words.slice(0, 12).map((w) => `"${w.replaceAll('"', "")}"*`).join(" ");
}

const s = (v: SQLInputValue | undefined) => (v === null || v === undefined ? null : String(v));
const n = (v: SQLInputValue | undefined) => (v === null || v === undefined ? null : Number(v));

function rowToProject(r: Row): Project {
  return { id: String(r.id), name: String(r.name), path: s(r.path), description: String(r.description ?? ""), repoUrl: s(r.repo_url), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
function rowToConversation(r: Row): Conversation {
  return { id: String(r.id), title: String(r.title), projectId: s(r.project_id), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
function rowToMessage(r: Row): StoredMessage {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    role: String(r.role) as StoredMessage["role"],
    content: String(r.content),
    createdAt: String(r.created_at),
    providerId: s(r.provider_id),
    model: s(r.model),
    promptTokens: n(r.prompt_tokens),
    completionTokens: n(r.completion_tokens),
  };
}
function rowToMemory(r: Row): MemoryItem {
  return {
    id: String(r.id),
    category: String(r.category) as MemoryItem["category"],
    content: String(r.content),
    projectId: s(r.project_id),
    scope: String(r.scope) as MemoryItem["scope"],
    tags: JSON.parse(String(r.tags)) as string[],
    source: String(r.source) as MemoryItem["source"],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}
