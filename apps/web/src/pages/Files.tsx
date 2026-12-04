import { useState } from "react";
import type { ActionRequest, PermissionSettings } from "@null/shared";
import { Button, EmptyState, Input, Panel, Skeleton } from "@null/ui";
import { ActionCard } from "../components/ActionCard.tsx";
import { bytes } from "../lib/format.ts";
import { navigate } from "../lib/router.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";

interface Entry { name: string; path: string; type: "dir" | "file" | "other"; size: number | null; modifiedAt: string | null }

export default function Files() {
  const api = useApi();
  const { toast } = useApp();
  const perms = useLoad((s) => api.get<PermissionSettings>("/api/settings/permissions", s), []);
  const [cwd, setCwd] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [preview, setPreview] = useState<{ path: string; content: string; truncated: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<{ path: string; type: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<ActionRequest | null>(null);

  /** The Files page uses the same audited action pipeline as the assistant. */
  const run = async <T,>(toolId: string, input: unknown): Promise<T | null> => {
    setBusy(true);
    try {
      const a = await api.post<ActionRequest>("/api/actions", { toolId, input });
      if (a.status === "succeeded") return a.result as T;
      if (a.status === "pending") {
        setPendingAction(a);
        return null;
      }
      toast(a.error ?? a.reason, "error");
      return null;
    } catch (e) {
      toast((e as Error).message, "error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const open = async (path: string) => {
    const r = await run<{ entries: Entry[] }>("fs.list", { path });
    if (r) {
      setCwd(path);
      setEntries(r.entries);
      setPreview(null);
      setResults(null);
    }
  };
  const read = async (path: string) => {
    const r = await run<{ path: string; content: string; truncated: boolean }>("fs.read", { path });
    if (r) setPreview(r);
  };
  const roots = perms.data?.allowedRoots ?? [];
  const sep = cwd?.includes("\\") ? "\\" : "/";
  const root = roots.find((r) => cwd?.startsWith(r));
  const parent = cwd && root && cwd !== root ? cwd.slice(0, cwd.lastIndexOf(sep)) || root : null;

  if (perms.loading) return <div className="page"><Skeleton height={200} /></div>;
  if (!roots.length)
    return (
      <div className="page">
        <h1>Files</h1>
        <EmptyState title="No folders are authorized" action={<Button variant="primary" onClick={() => navigate("settings")}>Authorize a folder</Button>}>
          NULL can only see folders you explicitly allow. Credential files such as .env and SSH keys stay blocked even inside them.
        </EmptyState>
      </div>
    );

  return (
    <div className="page stack-lg">
      <header className="page-head">
        <h1>Files</h1>
        <form className="row" onSubmit={async (e) => {
          e.preventDefault();
          if (!query.trim()) return;
          const r = await run<{ results: Array<{ path: string; type: string }> }>("fs.search", { root: cwd ?? roots[0], query: query.trim() });
          if (r) setResults(r.results);
        }}>
          <Input placeholder={`Find by name in ${cwd ?? roots[0]}`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search files" />
          <Button type="submit" disabled={busy}>Search</Button>
        </form>
      </header>
      {pendingAction && <ActionCard action={pendingAction} onDone={(a) => { setPendingAction(null); if (a.status === "succeeded") toast("Approved. Try again to see the result.", "ok"); }} />}
      <div className="files-layout">
        <Panel title="Authorized folders">
          <ul className="select-list">
            {roots.map((r) => <li key={r}><button className="linkish" onClick={() => open(r)} aria-current={root === r ? "true" : undefined}>{r}</button></li>)}
          </ul>
        </Panel>
        <Panel title={cwd ?? "Choose a folder"} actions={parent ? <Button size="sm" variant="ghost" onClick={() => open(parent)}>Up one level</Button> : undefined}>
          {results ? (
            <>
              <p className="muted">{results.length} match{results.length === 1 ? "" : "es"} for “{query}”. <button className="linkish" onClick={() => setResults(null)}>Back to folder</button></p>
              <ul className="plain-list">{results.map((r) => <li key={r.path}><button className="linkish" onClick={() => (r.type === "dir" ? open(r.path) : read(r.path))}>{r.path}</button></li>)}</ul>
            </>
          ) : !entries ? (
            <p className="muted">Select an authorized folder to browse it.</p>
          ) : entries.length === 0 ? (
            <p className="muted">This folder is empty.</p>
          ) : (
            <table className="table">
              <thead><tr><th>Name</th><th>Size</th><th>Modified</th></tr></thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.path}>
                    <td><button className="linkish" onClick={() => (e.type === "dir" ? open(e.path) : read(e.path))}>{e.type === "dir" ? `${e.name}/` : e.name}</button></td>
                    <td>{e.type === "file" ? bytes(e.size) : ""}</td>
                    <td>{e.modifiedAt ? new Date(e.modifiedAt).toLocaleDateString() : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
      {preview && (
        <Panel title={preview.path} hint={preview.truncated ? "Showing the first part of a large file." : undefined} actions={<Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Close</Button>}>
          <pre className="n-code">{preview.content}</pre>
        </Panel>
      )}
    </div>
  );
}
