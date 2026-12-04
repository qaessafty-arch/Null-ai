import { useEffect, useMemo, useState } from "react";
import type { MemoryCategory, MemoryItem, Project } from "@null/shared";
import { IndexedDbMemoryStore, memoryExport } from "@null/memory";
import { Badge, Button, EmptyState, Field, Input, Panel, Skeleton } from "@null/ui";
import { ago, downloadBlob } from "../lib/format.ts";
import { useApp } from "../lib/store.tsx";

const CATEGORIES: Array<[MemoryCategory, string]> = [
  ["preference", "Preference"],
  ["project", "Project"],
  ["conversation_summary", "Conversation summary"],
  ["development", "Development context"],
  ["workflow", "Workflow"],
];

/** Memory works with a server (SQLite) or, without one, in this browser (IndexedDB). */
interface Backend {
  where: "server" | "browser";
  list(q: string, category: string, projectId: string): Promise<MemoryItem[]>;
  add(i: { category: MemoryCategory; content: string; projectId: string | null; tags: string[] }): Promise<void>;
  update(id: string, content: string): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
  exportAll(): Promise<Blob>;
}

const browserStore = typeof indexedDB !== "undefined" ? new IndexedDbMemoryStore() : null;

export default function Memory({ param }: { param: string | undefined }) {
  const { api, status, toast } = useApp();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [projectId, setProjectId] = useState("");
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tick, setTick] = useState(0);
  const [adding, setAdding] = useState(param === "new");
  useEffect(() => {
    if (param === "new") setAdding(true);
  }, [param]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const backend = useMemo<Backend | null>(() => {
    if (api && status === "online")
      return {
        where: "server",
        list: (q, c, p) => api.get<MemoryItem[]>(`/api/memory?${new URLSearchParams({ ...(q ? { q } : {}), ...(c ? { category: c } : {}), ...(p ? { projectId: p } : {}) })}`),
        add: async (i) => void (await api.post("/api/memory", i)),
        update: async (id, content) => void (await api.patch(`/api/memory/${id}`, { content })),
        remove: async (id) => void (await api.del(`/api/memory/${id}`)),
        clear: async () => void (await api.del("/api/memory")),
        exportAll: () => api.download("/api/memory/export"),
      };
    if (!browserStore) return null;
    return {
      where: "browser",
      list: (q, c) => (q ? browserStore.search(q, c ? { category: c as MemoryCategory } : {}) : browserStore.list(c ? { category: c as MemoryCategory } : {})),
      add: async (i) => void (await browserStore.add({ ...i, scope: "local" }, "user")),
      update: async (id, content) => void (await browserStore.update(id, { content })),
      remove: (id) => browserStore.remove(id),
      clear: async () => void (await browserStore.clear()),
      exportAll: async () => new Blob([memoryExport(await browserStore.list({ limit: 100000 }))], { type: "application/json" }),
    };
  }, [api, status]);

  useEffect(() => {
    if (!backend) return;
    let alive = true;
    const t = setTimeout(() => backend.list(q.trim(), category, projectId).then((r) => alive && setItems(r)).catch((e) => toast((e as Error).message, "error")), 200);
    return () => { alive = false; clearTimeout(t); };
  }, [backend, q, category, projectId, tick, toast]);

  useEffect(() => {
    if (api && status === "online") api.get<Project[]>("/api/projects").then(setProjects).catch(() => {});
  }, [api, status]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    try { await fn(); toast(ok, "ok"); setTick((t) => t + 1); } catch (e) { toast((e as Error).message, "error"); }
  };

  if (status === "loading") return <div className="page"><Skeleton height={200} /></div>;
  if (!backend) return <div className="page"><EmptyState title="Memory is unavailable">This browser has no IndexedDB and no server is connected.</EmptyState></div>;

  return (
    <div className="page stack-lg">
      <header className="page-head">
        <div>
          <h1>Memory</h1>
          <p className="muted">
            {backend.where === "server" ? "Stored on your NULL server's local database. " : "Stored in this browser only (no server connected). "}
            NULL only remembers what you save here. Secrets are refused automatically.
          </p>
        </div>
        <div className="row">
          <Button variant="primary" onClick={() => setAdding(true)}>Add memory</Button>
          <Button onClick={async () => downloadBlob(await backend.exportAll(), "null-memory.json")}>Export</Button>
          <Button variant="ghost" onClick={() => confirm("Delete every memory? This cannot be undone.") && act(backend.clear, "All memories deleted.")}>Delete all</Button>
        </div>
      </header>

      {adding && <AddMemory projects={projects} onCancel={() => setAdding(false)} onAdd={(i) => act(async () => { await backend.add(i); setAdding(false); }, "Memory saved.")} />}

      <div className="row wrap">
        <Input placeholder="Search memory" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search memory" />
        <select className="n-input narrow" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {backend.where === "server" && (
          <select className="n-input narrow" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            <option value="global">Global only</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>

      {!items ? <Skeleton height={120} /> : items.length === 0 ? (
        <EmptyState title={q ? "Nothing matches" : "Nothing remembered yet"}>Save preferences, project facts and decisions you want NULL to keep in mind across conversations.</EmptyState>
      ) : (
        <ul className="memory-list">
          {items.map((m) => (
            <li key={m.id}>
              {editing === m.id ? (
                <form className="stack" onSubmit={(e) => { e.preventDefault(); void act(async () => { await backend.update(m.id, draft); setEditing(null); }, "Memory updated."); }}>
                  <textarea className="n-input" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Memory text" />
                  <div className="row"><Button type="submit" variant="primary">Save</Button><Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button></div>
                </form>
              ) : (
                <>
                  <p>{m.content}</p>
                  <div className="row-between">
                    <span className="row">
                      <Badge tone="arc">{CATEGORIES.find((c) => c[0] === m.category)?.[1] ?? m.category}</Badge>
                      {m.projectId && <Badge>{projects.find((p) => p.id === m.projectId)?.name ?? "Project"}</Badge>}
                      <small className="muted">{m.source === "user" ? "Saved by you" : `Saved by ${m.source}`}, {ago(m.updatedAt)}</small>
                    </span>
                    <span className="row">
                      <Button size="sm" variant="ghost" onClick={() => { setEditing(m.id); setDraft(m.content); }}>Edit</Button>
                      <Button size="sm" variant="ghost" onClick={() => act(() => backend.remove(m.id), "Memory deleted.")}>Delete</Button>
                    </span>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AddMemory({ projects, onAdd, onCancel }: { projects: Project[]; onAdd: (i: { category: MemoryCategory; content: string; projectId: string | null; tags: string[] }) => void; onCancel: () => void }) {
  const [content, setContent] = useState("");
  const [category, setCategory] = useState<MemoryCategory>("preference");
  const [projectId, setProjectId] = useState("");
  return (
    <Panel title="Add memory">
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); onAdd({ content, category, projectId: projectId || null, tags: [] }); }}>
        <Field label="What should NULL remember?"><textarea className="n-input" rows={3} value={content} onChange={(e) => setContent(e.target.value)} required maxLength={20000} /></Field>
        <div className="form-grid two">
          <Field label="Category">
            <select className="n-input" value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory)}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </Field>
          {projects.length > 0 && (
            <Field label="Project" hint="Project memories only appear in that project.">
              <select className="n-input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Global</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          )}
        </div>
        <div className="row"><Button variant="primary" type="submit" disabled={!content.trim()}>Save memory</Button><Button variant="ghost" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Panel>
  );
}
