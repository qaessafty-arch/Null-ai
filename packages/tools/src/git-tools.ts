import { z } from "zod";
import { defineTool, type ToolDefinition } from "@null/core";
import { NullError } from "@null/shared";
import { checkPathInRoots } from "./paths.ts";
import { runProcess } from "./proc.ts";

const RepoPath = z.string().min(1).max(4096);
/** Conservative ref-name rule: no option injection ("-x"), no ranges, no shell-ish characters. */
const RefName = z.string().regex(/^(?!-)(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/, "invalid branch/remote name");

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };

async function git(repo: string, args: string[], signal: AbortSignal) {
  const r = await runProcess("git", ["-C", repo, "--no-pager", ...args], { signal, env: GIT_ENV });
  if (r.exitCode !== 0) throw new NullError("git_failed", (r.stderr || r.stdout).trim().slice(0, 2000) || `git exited with ${r.exitCode}`);
  return r.stdout;
}

const repoScope = <T extends { repoPath: string }>(i: T, s: { allowedRoots: string[] }) => checkPathInRoots(i.repoPath, s.allowedRoots);

export function parseStatus(porcelain: string) {
  const lines = porcelain.split("\n").filter(Boolean);
  const head = lines.find((l) => l.startsWith("# branch.head "))?.slice(14) ?? null;
  const upstream = lines.find((l) => l.startsWith("# branch.upstream "))?.slice(18) ?? null;
  const ab = lines.find((l) => l.startsWith("# branch.ab "))?.match(/\+(\d+) -(\d+)/);
  const files = lines
    .filter((l) => !l.startsWith("#"))
    .map((l) => {
      if (l.startsWith("? ")) return { path: l.slice(2), index: "?", worktree: "?" };
      if (l.startsWith("1 ") || l.startsWith("2 ")) {
        const parts = l.split(" ");
        const xy = parts[1] ?? "..";
        const pathPart = l.startsWith("2 ") ? parts.slice(9).join(" ").split("\t")[0]! : parts.slice(8).join(" ");
        return { path: pathPart, index: xy[0]!, worktree: xy[1]! };
      }
      if (l.startsWith("u ")) return { path: l.split(" ").slice(10).join(" "), index: "U", worktree: "U" };
      return { path: l, index: "?", worktree: "?" };
    });
  return { branch: head, upstream, ahead: ab ? Number(ab[1]) : 0, behind: ab ? Number(ab[2]) : 0, clean: files.length === 0, files };
}

export function gitTools(): ToolDefinition<any, any>[] {
  const status = defineTool({
    id: "git.status",
    title: "Git status",
    description: "Show branch, ahead/behind and changed files of a repository inside an authorized folder.",
    category: "git",
    input: z.object({ repoPath: RepoPath }),
    risk: "read",
    summarize: (i) => `git status in ${i.repoPath}`,
    checkScope: repoScope,
    async execute(i, ctx) {
      return parseStatus(await git(i.repoPath, ["status", "--porcelain=v2", "--branch"], ctx.signal));
    },
  });

  const log = defineTool({
    id: "git.log",
    title: "Git log",
    description: "Recent commits of a repository.",
    category: "git",
    input: z.object({ repoPath: RepoPath, limit: z.number().int().min(1).max(200).default(20) }),
    risk: "read",
    summarize: (i) => `git log (${i.limit}) in ${i.repoPath}`,
    checkScope: repoScope,
    async execute(i, ctx) {
      const out = await git(i.repoPath, ["log", `-n${i.limit}`, "--pretty=format:%H%x1f%an%x1f%aI%x1f%s"], ctx.signal).catch((e) => {
        if (String(e.message).includes("does not have any commits")) return "";
        throw e;
      });
      return out
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          const [hash, author, date, subject] = l.split("\x1f");
          return { hash, author, date, subject };
        });
    },
  });

  const diff = defineTool({
    id: "git.diff",
    title: "Git diff",
    description: "Show uncommitted changes (or staged changes).",
    category: "git",
    input: z.object({ repoPath: RepoPath, staged: z.boolean().default(false) }),
    risk: "read",
    summarize: (i) => `git diff${i.staged ? " --staged" : ""} in ${i.repoPath}`,
    checkScope: repoScope,
    async execute(i, ctx) {
      const out = await git(i.repoPath, ["diff", ...(i.staged ? ["--staged"] : []), "--stat", "--patch", "--no-color"], ctx.signal);
      return { diff: out.slice(0, 100_000), truncated: out.length > 100_000 };
    },
  });

  const branches = defineTool({
    id: "git.branches",
    title: "Git branches",
    description: "List local branches.",
    category: "git",
    input: z.object({ repoPath: RepoPath }),
    risk: "read",
    summarize: (i) => `List branches in ${i.repoPath}`,
    checkScope: repoScope,
    async execute(i, ctx) {
      const out = await git(i.repoPath, ["branch", "--format=%(HEAD)%(refname:short)"], ctx.signal);
      return out.split("\n").filter(Boolean).map((l) => ({ name: l.slice(1), current: l.startsWith("*") }));
    },
  });

  const gitWriteScope = async <T extends { repoPath: string }>(i: T, s: { allowedRoots: string[]; gitWritesEnabled: boolean }) => {
    if (!s.gitWritesEnabled) return { ok: false as const, reason: "Git write operations are disabled. Enable them in Settings → Permissions." };
    return checkPathInRoots(i.repoPath, s.allowedRoots);
  };

  const commit = defineTool({
    id: "git.commit",
    title: "Git commit",
    description: "Commit the currently staged changes (or all tracked changes if all=true) with a message. Never pushes.",
    category: "git",
    input: z.object({ repoPath: RepoPath, message: z.string().min(1).max(5000), all: z.boolean().default(false) }),
    risk: "write",
    summarize: (i) => `git commit${i.all ? " -a" : ""} in ${i.repoPath}: "${i.message.split("\n")[0]}"`,
    checkScope: gitWriteScope,
    async execute(i, ctx) {
      // The message is one argv element after -m; no shell is involved.
      await git(i.repoPath, ["commit", ...(i.all ? ["-a"] : []), "-m", i.message], ctx.signal);
      const hash = (await git(i.repoPath, ["rev-parse", "HEAD"], ctx.signal)).trim();
      return { hash };
    },
  });

  const push = defineTool({
    id: "git.push",
    title: "Git push",
    description: "Push a branch to a remote. Always requires typed confirmation. Never force-pushes.",
    category: "git",
    input: z.object({ repoPath: RepoPath, remote: RefName.default("origin"), branch: RefName }),
    risk: "destructive",
    timeoutMs: 120_000,
    summarize: (i) => `git push ${i.remote} ${i.branch} from ${i.repoPath}`,
    checkScope: gitWriteScope,
    async execute(i, ctx) {
      const out = await runProcess("git", ["-C", i.repoPath, "push", "--", i.remote, i.branch], { signal: ctx.signal, env: GIT_ENV });
      if (out.exitCode !== 0) throw new NullError("git_failed", out.stderr.trim().slice(0, 2000));
      return { output: (out.stdout + out.stderr).trim() };
    },
  });

  return [status, log, diff, branches, commit, push];
}
