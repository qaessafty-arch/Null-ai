import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { memoryExport } from "@null/memory";
import { MemoryCategory, MemoryInput, MemoryScope, NullError, ProjectInput } from "@null/shared";
import type { NullContext } from "../context.ts";
import { parse } from "../http.ts";

export function dataRoutes(app: FastifyInstance, ctx: NullContext) {
  /* ── conversations ── */
  app.get("/api/conversations", async (req) => {
    const q = parse(z.object({ q: z.string().max(200).optional(), projectId: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query);
    if (q.q?.trim()) return ctx.store.searchConversations(q.q, q.limit);
    return ctx.store.listConversations({ limit: q.limit, offset: q.offset, ...(q.projectId ? { projectId: q.projectId } : {}) });
  });
  app.get("/api/conversations/:id", async (req) => {
    const { id } = req.params as { id: string };
    const c = ctx.store.getConversation(id);
    if (!c) throw new NullError("not_found", "Conversation not found.", 404);
    return { ...c, messages: ctx.store.listMessages(id), actions: ctx.actions.list({ conversationId: id }) };
  });
  app.patch("/api/conversations/:id", async (req) => {
    const { id } = req.params as { id: string };
    const { title } = parse(z.object({ title: z.string().min(1).max(120) }), req.body);
    ctx.store.renameConversation(id, title);
    return ctx.store.getConversation(id);
  });
  app.delete("/api/conversations/:id", async (req) => {
    ctx.store.deleteConversation((req.params as { id: string }).id);
    return { ok: true };
  });
  app.delete("/api/conversations", async () => ({ deleted: ctx.store.deleteAllConversations() }));
  app.get("/api/conversations/:id/export", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { format } = parse(z.object({ format: z.enum(["json", "md"]).default("md") }), req.query);
    const c = ctx.store.getConversation(id);
    if (!c) throw new NullError("not_found", "Conversation not found.", 404);
    const messages = ctx.store.listMessages(id);
    const safeName = c.title.replace(/[^\w.-]+/g, "_").slice(0, 60) || "conversation";
    if (format === "json") {
      reply.header("content-disposition", `attachment; filename="${safeName}.json"`);
      return { ...c, messages };
    }
    reply.header("content-type", "text/markdown; charset=utf-8").header("content-disposition", `attachment; filename="${safeName}.md"`);
    return [`# ${c.title}`, `_Exported from NULL · ${new Date().toISOString()}_`, "", ...messages.map((m) => `### ${m.role}${m.model ? ` · ${m.model}` : ""}\n\n${m.content}\n`)].join("\n");
  });

  /* ── memory ── */
  const memQuery = z.object({ q: z.string().max(200).optional(), category: MemoryCategory.optional(), projectId: z.string().optional(), scope: MemoryScope.optional() });
  app.get("/api/memory", async (req) => {
    const q = parse(memQuery, req.query);
    const filter = { ...(q.category ? { category: q.category } : {}), ...(q.scope ? { scope: q.scope } : {}), ...(q.projectId ? { projectId: q.projectId === "global" ? null : q.projectId } : {}) };
    return q.q?.trim() ? ctx.store.memory.search(q.q, filter) : ctx.store.memory.list(filter);
  });
  app.post("/api/memory", async (req) => {
    const input = parse(MemoryInput, req.body);
    if (input.scope === "cloud") throw new NullError("unsupported", "Cloud memory sync is not enabled. Memory is stored locally.", 422);
    return ctx.store.memory.add(input, "user");
  });
  app.patch("/api/memory/:id", async (req) => {
    const patch = parse(MemoryInput.partial().omit({ scope: true }), req.body);
    return ctx.store.memory.update((req.params as { id: string }).id, patch);
  });
  app.delete("/api/memory/:id", async (req) => {
    await ctx.store.memory.remove((req.params as { id: string }).id);
    return { ok: true };
  });
  app.delete("/api/memory", async (req) => {
    const q = parse(z.object({ projectId: z.string().optional() }), req.query);
    return { deleted: await ctx.store.memory.clear(q.projectId === undefined ? {} : { projectId: q.projectId === "global" ? null : q.projectId }) };
  });
  app.get("/api/memory/export", async (_req, reply) => {
    reply.header("content-type", "application/json").header("content-disposition", 'attachment; filename="null-memory.json"');
    return memoryExport(await ctx.store.memory.list({ limit: 100_000 }));
  });

  /* ── projects ── */
  app.get("/api/projects", async () => ctx.store.listProjects());
  app.post("/api/projects", async (req) => ctx.store.createProject(parse(ProjectInput, req.body)));
  app.get("/api/projects/:id", async (req) => {
    const p = ctx.store.getProject((req.params as { id: string }).id);
    if (!p) throw new NullError("not_found", "Project not found.", 404);
    return p;
  });
  app.put("/api/projects/:id", async (req) => ctx.store.updateProject((req.params as { id: string }).id, parse(ProjectInput.partial(), req.body)));
  app.delete("/api/projects/:id", async (req) => {
    ctx.store.deleteProject((req.params as { id: string }).id);
    return { ok: true };
  });

  /** Git overview for a project. Runs read-only git tools as the user (audited, scope-checked). */
  app.get("/api/projects/:id/git", async (req) => {
    const p = ctx.store.getProject((req.params as { id: string }).id);
    if (!p) throw new NullError("not_found", "Project not found.", 404);
    if (!p.path) return { available: false, reason: "Project has no folder." };
    const run = async (toolId: string, input: unknown) => {
      const a = await ctx.actions.propose({ toolId, input, requestedBy: "user" });
      if (a.status !== "approved") return { error: a.reason };
      const done = await ctx.actions.execute(a.id);
      return done.status === "succeeded" ? { result: done.result } : { error: done.error ?? done.status };
    };
    const status = await run("git.status", { repoPath: p.path });
    if ("error" in status) return { available: false, reason: status.error };
    const log = await run("git.log", { repoPath: p.path, limit: 15 });
    return { available: true, status: status.result, commits: "result" in log ? log.result : [] };
  });

  /* ── GitHub (token stored in the vault; read-only) ── */
  app.put("/api/integrations/github/token", async (req) => {
    const { token } = parse(z.object({ token: z.string().min(10).max(300) }), req.body);
    ctx.vault.set("github", token.trim());
    return { ok: true };
  });
  app.delete("/api/integrations/github/token", async () => {
    ctx.vault.delete("github");
    return { ok: true };
  });
  app.get("/api/integrations/github/status", async () => ({ configured: ctx.vault.has("github") }));
  app.get("/api/integrations/github/:owner/:repo", async (req) => {
    const { owner, repo } = parse(z.object({ owner: z.string().regex(/^[\w.-]{1,100}$/), repo: z.string().regex(/^[\w.-]{1,100}$/) }), req.params);
    const token = ctx.vault.get("github");
    const headers = { accept: "application/vnd.github+json", "user-agent": "null-ai", ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const get = async (p: string) => {
      const res = await fetch(`https://api.github.com/repos/${owner}/${repo}${p}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new NullError("github_error", `GitHub returned ${res.status}`, res.status === 404 ? 404 : 502);
      return res.json();
    };
    const [info, pulls, runs] = await Promise.all([get(""), get("/pulls?state=open&per_page=10"), get("/actions/runs?per_page=10").catch(() => ({ workflow_runs: [] }))]);
    const i = info as Record<string, unknown>;
    return {
      fullName: i.full_name, description: i.description, defaultBranch: i.default_branch, stars: i.stargazers_count, openIssues: i.open_issues_count, private: i.private, htmlUrl: i.html_url,
      pulls: (pulls as Array<Record<string, any>>).map((p) => ({ number: p.number, title: p.title, author: p.user?.login, url: p.html_url, draft: p.draft })),
      runs: ((runs as { workflow_runs: Array<Record<string, any>> }).workflow_runs ?? []).map((r) => ({ id: r.id, name: r.name, branch: r.head_branch, status: r.status, conclusion: r.conclusion, url: r.html_url, createdAt: r.created_at })),
    };
  });
}
