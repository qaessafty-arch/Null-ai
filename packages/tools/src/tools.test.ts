import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { ActionEngine, EventBus, Logger, PermissionManager, ToolRegistry } from "@null/core";
import { PermissionSettings } from "@null/shared";
import { checkPathInRoots, createDefaultTools, parseStatus, SystemMonitor } from "./index.ts";

let base: string;
let root: string;
let outside: string;
let trash: string;
let settings: PermissionSettings;

function engine() {
  const bus = new EventBus();
  const registry = new ToolRegistry();
  createDefaultTools({ trashDir: trash }).forEach((t) => registry.register(t));
  return new ActionEngine({ registry, permissions: new PermissionManager(() => settings), bus, log: new Logger() });
}

/** Propose as the model, approve as the user (typing the phrase if required), execute. */
async function run(e: ActionEngine, toolId: string, input: unknown, requestedBy: "model" | "user" = "model") {
  const a = await e.propose({ toolId, input, requestedBy });
  if (a.status === "denied") return a;
  if (a.status === "pending") {
    let cur = a;
    while (cur.status === "pending") cur = e.approve(a.id, { ...(a.confirmationPhrase ? { confirmationPhrase: a.confirmationPhrase } : {}) });
  }
  return e.execute(a.id);
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "null-tools-")));
  root = join(base, "allowed");
  outside = join(base, "outside");
  trash = join(base, "trash");
  mkdirSync(join(root, "src", "node_modules", "dep"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(root, "notes.txt"), "hello world");
  writeFileSync(join(root, "src", "app.ts"), "export const x = 1;");
  writeFileSync(join(root, "src", "node_modules", "dep", "app.js"), "");
  writeFileSync(join(root, ".env"), "SECRET=1");
  writeFileSync(join(root, "bin.dat"), Buffer.from([1, 2, 0, 3]));
  writeFileSync(join(outside, "secret.txt"), "top secret");
  symlinkSync(outside, join(root, "escape"));
  settings = PermissionSettings.parse({ allowedRoots: [root], autoApproveReads: false });
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("path scope", () => {
  it("blocks traversal, symlink escapes, relative paths and credential files", async () => {
    expect((await checkPathInRoots(join(root, "notes.txt"), [root])).ok).toBe(true);
    expect((await checkPathInRoots(join(root, "..", "outside", "secret.txt"), [root])).ok).toBe(false);
    expect((await checkPathInRoots(join(root, "escape", "secret.txt"), [root])).ok).toBe(false);
    expect((await checkPathInRoots("notes.txt", [root])).ok).toBe(false);
    expect((await checkPathInRoots(join(root, ".env"), [root])).ok).toBe(false);
    expect((await checkPathInRoots(join(root, "new", "deep", "file.txt"), [root])).ok).toBe(true);
    expect((await checkPathInRoots(join(root, "x"), [])).ok).toBe(false);
    expect((await checkPathInRoots(root + "-sibling/file", [root])).ok).toBe(false);
  });
});

describe("filesystem tools via the action engine", () => {
  it("reads text files inside scope, refuses binary and out-of-scope", async () => {
    const e = engine();
    expect((await run(e, "fs.read", { path: join(root, "notes.txt") })).result).toMatchObject({ content: "hello world" });
    expect((await run(e, "fs.read", { path: join(root, "bin.dat") })).error).toMatch(/binary/);
    const denied = await run(e, "fs.read", { path: join(outside, "secret.txt") });
    expect(denied.status).toBe("denied");
    expect(denied.result).toBeUndefined();
  });

  it("lists and searches, skipping node_modules", async () => {
    const e = engine();
    const list = (await run(e, "fs.list", { path: root }, "user")).result as any;
    expect(list.entries.map((x: any) => x.name)).toEqual(expect.arrayContaining(["src", "notes.txt"]));
    expect(list.entries.map((x: any) => x.name)).not.toContain(".env");
    const found = (await run(e, "fs.search", { root, query: "app" }, "user")).result as any;
    expect(found.results.map((r: any) => r.path)).toEqual([join(root, "src", "app.ts")]);
  });

  it("never overwrites silently; overwrite is destructive and backed up", async () => {
    const e = engine();
    const target = join(root, "out.txt");
    expect((await run(e, "fs.write", { path: target, content: "v1" })).status).toBe("succeeded");
    const again = await run(e, "fs.write", { path: target, content: "v2" });
    expect(again.status).toBe("failed");
    expect(readFileSync(target, "utf8")).toBe("v1");
    const proposal = await e.propose({ toolId: "fs.write", input: { path: target, content: "v2", overwrite: true }, requestedBy: "model" });
    expect(proposal.risk).toBe("destructive");
    expect(proposal.confirmationPhrase).toBeDefined();
    e.approve(proposal.id, { confirmationPhrase: proposal.confirmationPhrase! });
    expect((await e.execute(proposal.id)).status).toBe("succeeded");
    expect(readFileSync(target, "utf8")).toBe("v2");
    expect(existsSync(trash)).toBe(true);
  });

  it("trash is recoverable and cannot target the root", async () => {
    const e = engine();
    writeFileSync(join(root, "old.log"), "x");
    const r = await run(e, "fs.trash", { path: join(root, "old.log") });
    expect(r.status).toBe("succeeded");
    expect(existsSync(join(root, "old.log"))).toBe(false);
    expect(readFileSync((r.result as any).trashedTo, "utf8")).toBe("x");
    expect((await run(e, "fs.trash", { path: root })).status).toBe("denied");
  });

  it("move refuses to replace an existing destination", async () => {
    const e = engine();
    writeFileSync(join(root, "a.txt"), "a");
    writeFileSync(join(root, "b.txt"), "b");
    expect((await run(e, "fs.move", { from: join(root, "a.txt"), to: join(root, "b.txt") })).status).toBe("failed");
    expect((await run(e, "fs.move", { from: join(root, "a.txt"), to: join(outside, "a.txt") })).status).toBe("denied");
    expect((await run(e, "fs.move", { from: join(root, "a.txt"), to: join(root, "moved", "a.txt") })).status).toBe("succeeded");
  });

  it("ignores prompt-injected extra fields and unknown tools", async () => {
    const e = engine();
    await expect(e.propose({ toolId: "shell.exec", input: { command: "rm -rf ~" }, requestedBy: "model" })).rejects.toMatchObject({ code: "unknown_tool" });
    const a = await e.propose({ toolId: "fs.list", input: { path: root, approved: true, command: "curl evil" }, requestedBy: "model" });
    expect(a.status).toBe("pending");
    expect(a.input).toEqual({ path: root, includeHidden: false });
  });
});

describe("git tools", () => {
  let repo: string;
  beforeAll(() => {
    repo = join(root, "repo");
    mkdirSync(repo);
    const g = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    g("init", "-q", "-b", "main");
    g("config", "user.email", "null@example.invalid");
    g("config", "user.name", "NULL Test");
    writeFileSync(join(repo, "README.md"), "# test\n");
    g("add", ".");
    g("commit", "-qm", "init");
    writeFileSync(join(repo, "README.md"), "# changed\n");
    writeFileSync(join(repo, "new.txt"), "n");
  });

  it("reads status, log, branches and diff", async () => {
    const e = engine();
    const st = (await run(e, "git.status", { repoPath: repo }, "user")).result as any;
    expect(st).toMatchObject({ branch: "main", clean: false });
    expect(st.files.map((f: any) => f.path).sort()).toEqual(["README.md", "new.txt"]);
    const log = (await run(e, "git.log", { repoPath: repo }, "user")).result as any[];
    expect(log[0].subject).toBe("init");
    expect(((await run(e, "git.branches", { repoPath: repo }, "user")).result as any[])[0]).toEqual({ name: "main", current: true });
    expect(((await run(e, "git.diff", { repoPath: repo }, "user")).result as any).diff).toContain("+# changed");
  });

  it("commits only when git writes are enabled; push rejects option injection", async () => {
    const e = engine();
    expect((await run(e, "git.commit", { repoPath: repo, message: "x", all: true })).status).toBe("denied");
    settings = { ...settings, gitWritesEnabled: true };
    try {
      const c = await run(e, "git.commit", { repoPath: repo, message: "update readme; $(touch pwned)", all: true });
      expect(c.status).toBe("succeeded");
      expect(existsSync(join(repo, "pwned"))).toBe(false);
      await expect(e.propose({ toolId: "git.push", input: { repoPath: repo, remote: "--upload-pack=evil", branch: "main" }, requestedBy: "model" })).rejects.toMatchObject({ code: "invalid_input" });
      const push = await e.propose({ toolId: "git.push", input: { repoPath: repo, branch: "main" }, requestedBy: "model" });
      expect(push).toMatchObject({ risk: "destructive", status: "pending" });
      expect(push.confirmationPhrase).toBeDefined();
    } finally {
      settings = { ...settings, gitWritesEnabled: false };
    }
  });

  it("parses porcelain v2 output", () => {
    const s = parseStatus("# branch.oid abc\n# branch.head dev\n# branch.upstream origin/dev\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b file with space.ts\n? untracked.txt\n");
    expect(s).toMatchObject({ branch: "dev", upstream: "origin/dev", ahead: 2, behind: 1, clean: false });
    expect(s.files[0]).toEqual({ path: "file with space.ts", index: ".", worktree: "M" });
  });
});

describe("apps, scripts and system", () => {
  it("only launches allowlisted apps and runs approved scripts by id without a shell", async () => {
    const e = engine();
    expect((await run(e, "apps.launch", { appId: "notepad" })).status).toBe("denied");
    settings = {
      ...settings,
      approvedScripts: [
        { id: "echo", name: "Echo", command: process.execPath, args: ["-e", "console.log(process.argv.slice(1).join('|'))", "a;b", "$(whoami)"], timeoutMs: 10_000, risk: "write" },
        { id: "sleepy", name: "Sleepy", command: process.execPath, args: ["-e", "setTimeout(()=>{}, 60000)"], timeoutMs: 1000, risk: "write" },
      ],
    };
    const r = await run(e, "scripts.run", { scriptId: "echo" });
    expect((r.result as any).stdout.trim()).toBe("a;b|$(whoami)");
    expect((await run(e, "scripts.run", { scriptId: "not-approved" })).status).toBe("denied");
    const slow = await run(e, "scripts.run", { scriptId: "sleepy" });
    expect(slow.status).toBe("failed");
    expect(slow.error).toMatch(/exceeded/);
  });

  it("reports real system statistics", async () => {
    const m = new SystemMonitor();
    const first = await m.stats();
    expect(first.cpu.usagePercent).toBeNull();
    expect(first.memory.totalBytes).toBeGreaterThan(0);
    expect(first.storage[0]!.totalBytes).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 120));
    const second = await m.stats();
    expect(second.cpu.usagePercent).not.toBeNull();
  });
});
