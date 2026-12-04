import { useEffect, useState } from "react";
import type { MemoryItem, Project } from "@null/shared";
import { Badge, Button, EmptyState, Field, Input, Panel, Skeleton } from "@null/ui";
import { ago } from "../lib/format.ts";
import { navigate } from "../lib/router.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";

interface GitInfo {
  available: boolean;
  reason?: string;
  status?: { branch: string | null; upstream: string | null; ahead: number; behind: number; clean: boolean; files: Array<{ path: string; index: string; worktree: string }> };
  commits?: Array<{ hash: string; author: string; date: string; subject: string }>;
}
interface GitHubInfo {
  fullName: string;
  description: string | null;
  defaultBranch: string;
  stars: number;
  openIssues: number;
  htmlUrl: string;
  pulls: Array<{ number: number; title: string; author: string; url: string; draft: boolean }>;
  runs: Array<{ id: number; name: string; branch: string; status: string; conclusion: string | null; url: string; createdAt: string }>;
}

export default function Projects({ param }: { param: string | undefined }) {
  const api = useApi();
  const { toast } = useApp();
  const list = useLoad((s) => api.get<Project[]>("/api/projects", s), []);
  const creating = param === "new";
  const selected = param && param !== "new" ? list.data?.find((p) => p.id === param) : undefined;

  return (
    <div className="page split">
      <div className="split-side">
        <header className="page-head">
          <h1>Projects</h1>
          <Button variant="primary" onClick={() => navigate("projects", "new")}>New project</Button>
        </header>
        {list.loading && !list.data ? (
          <div className="stack"><Skeleton height={48} /><Skeleton height={48} /></div>
        ) : list.data?.length === 0 ? (
          <EmptyState title="No projects yet">Create a project for each codebase or workspace. NULL keeps its memory and conversations separate.</EmptyState>
        ) : (
          <ul className="select-list">
            {list.data?.map((p) => (
              <li key={p.id}>
                <a href={`#/projects/${p.id}`} aria-current={p.id === param ? "page" : undefined}>
                  <b>{p.name}</b>
                  <small className="muted">{p.path ?? "No folder"}</small>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="split-main">
        {creating ? (
          <ProjectForm
            onSaved={(p) => {
              list.reload();
              toast(`Project ${p.name} created.`, "ok");
              navigate("projects", p.id);
            }}
          />
        ) : selected ? (
          <ProjectDetail key={selected.id} project={selected} onChanged={list.reload} />
        ) : (
          <EmptyState title="Select a project">Projects give NULL context: a folder, a repository and their own memory.</EmptyState>
        )}
      </div>
    </div>
  );
}

function ProjectForm({ initial, onSaved }: { initial?: Project; onSaved: (p: Project) => void }) {
  const api = useApi();
  const [name, setName] = useState(initial?.name ?? "");
  const [path, setPath] = useState(initial?.path ?? "");
  const [repoUrl, setRepoUrl] = useState(initial?.repoUrl ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [error, setError] = useState<string | null>(null);
  return (
    <Panel title={initial ? "Edit project" : "New project"}>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const body = { name, path: path.trim() || null, repoUrl: repoUrl.trim() || null, description };
            const p = initial ? await api.put<Project>(`/api/projects/${initial.id}`, body) : await api.post<Project>("/api/projects", body);
            onSaved(p);
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
        <Field label="Folder" hint="Absolute path. To show git status, the folder must be inside an authorized folder (Settings → Permissions).">
          <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\\Users\\you\\code\\app" />
        </Field>
        <Field label="GitHub repository" hint="owner/name, for pull requests and CI runs."><Input value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} placeholder="owner/repo" /></Field>
        <Field label="Description" hint="Shared with the assistant as context in this project's conversations.">
          <textarea className="n-input" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </Field>
        {error && <p className="form-error">{error}</p>}
        <div><Button variant="primary" type="submit">{initial ? "Save project" : "Create project"}</Button></div>
      </form>
    </Panel>
  );
}

function ProjectDetail({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const api = useApi();
  const { toast } = useApp();
  const [editing, setEditing] = useState(false);
  const git = useLoad((s) => api.get<GitInfo>(`/api/projects/${project.id}/git`, s), [project.id]);
  const memory = useLoad((s) => api.get<MemoryItem[]>(`/api/memory?projectId=${project.id}`, s), [project.id]);
  const [gh, setGh] = useState<GitHubInfo | null>(null);
  const [ghError, setGhError] = useState<string | null>(null);
  const repo = project.repoUrl?.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");

  useEffect(() => {
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
    api.get<GitHubInfo>(`/api/integrations/github/${repo}`).then(setGh).catch((e) => setGhError((e as Error).message));
  }, [api, repo]);

  if (editing) return <ProjectForm initial={project} onSaved={() => { setEditing(false); onChanged(); }} />;

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>{project.name}</h1>
          {project.description && <p className="muted">{project.description}</p>}
        </div>
        <div className="row">
          <Button onClick={() => { sessionStorage.setItem("null.prefill", `In project ${project.name}: `); navigate("assistant", "new"); }}>Ask about it</Button>
          <Button variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
          <Button variant="ghost" onClick={async () => {
            if (!confirm(`Delete project ${project.name}? Its memories are deleted too. Files on disk are not touched.`)) return;
            await api.del(`/api/projects/${project.id}`);
            toast("Project deleted.", "ok");
            onChanged();
            navigate("projects");
          }}>Delete</Button>
        </div>
      </header>

      <Panel title="Repository" hint={project.path ?? "No folder set"} actions={<Button size="sm" variant="ghost" onClick={git.reload}>Refresh</Button>}>
        {git.loading ? <Skeleton height={60} /> : git.error ? <p className="form-error">{git.error}</p> : !git.data?.available ? (
          <p className="muted">{git.data?.reason ?? "Git information unavailable."}</p>
        ) : (
          <>
            <div className="row">
              <Badge tone="arc">{git.data.status!.branch ?? "detached"}</Badge>
              {git.data.status!.upstream && <small className="muted">tracks {git.data.status!.upstream}</small>}
              {git.data.status!.ahead > 0 && <Badge tone="wait">{git.data.status!.ahead} to push</Badge>}
              {git.data.status!.behind > 0 && <Badge tone="wait">{git.data.status!.behind} behind</Badge>}
              <Badge tone={git.data.status!.clean ? "ok" : "wait"}>{git.data.status!.clean ? "Clean" : `${git.data.status!.files.length} changed`}</Badge>
            </div>
            {!git.data.status!.clean && (
              <ul className="plain-list files-changed">
                {git.data.status!.files.slice(0, 30).map((f) => (
                  <li key={f.path}><code>{f.index}{f.worktree}</code> {f.path}</li>
                ))}
              </ul>
            )}
            <h3 className="sub">Recent commits</h3>
            <ul className="plain-list">
              {git.data.commits?.map((c) => (
                <li key={c.hash} className="row-between">
                  <span>{c.subject}</span>
                  <small className="muted">{c.author}, {ago(c.date)}</small>
                </li>
              ))}
            </ul>
            <p className="muted small">NULL never commits, pushes or switches branches on its own. Those actions need git writes enabled and your approval each time.</p>
          </>
        )}
      </Panel>

      {repo && (
        <Panel title="GitHub" hint={repo}>
          {ghError ? <p className="form-error">{ghError} — add a GitHub token in Settings for private repositories.</p> : !gh ? <Skeleton height={60} /> : (
            <div className="two-col">
              <div>
                <h3 className="sub">Open pull requests</h3>
                {gh.pulls.length === 0 ? <p className="muted">None.</p> : (
                  <ul className="plain-list">{gh.pulls.map((p) => <li key={p.number}><a href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title}</a> <small className="muted">{p.author}{p.draft ? ", draft" : ""}</small></li>)}</ul>
                )}
              </div>
              <div>
                <h3 className="sub">CI runs</h3>
                {gh.runs.length === 0 ? <p className="muted">No workflow runs.</p> : (
                  <ul className="plain-list">
                    {gh.runs.map((r) => (
                      <li key={r.id} className="row-between">
                        <a href={r.url} target="_blank" rel="noreferrer">{r.name} on {r.branch}</a>
                        <Badge tone={r.conclusion === "success" ? "ok" : r.conclusion === "failure" ? "bad" : r.status === "completed" ? "off" : "arc"}>{r.conclusion ?? r.status}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </Panel>
      )}

      <Panel title="Project memory" hint="Only visible in this project's conversations." actions={<Button size="sm" variant="ghost" onClick={() => navigate("memory")}>Manage</Button>}>
        {memory.data?.filter((m) => m.projectId === project.id).length ? (
          <ul className="plain-list">{memory.data.filter((m) => m.projectId === project.id).map((m) => <li key={m.id}>{m.content}</li>)}</ul>
        ) : (
          <p className="muted">Nothing saved for this project yet.</p>
        )}
      </Panel>
    </div>
  );
}
