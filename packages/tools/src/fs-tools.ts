import { mkdir, open, readdir, rename, stat, writeFile, cp, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { defineTool, type ToolDefinition } from "@null/core";
import { NullError } from "@null/shared";
import { checkAll, checkPathInRoots } from "./paths.ts";

const AbsPath = z.string().min(1).max(4096);
const SKIP_DIRS = new Set(["node_modules", ".git", "target", "dist", ".next", "__pycache__", ".venv"]);

export function filesystemTools(opts: { trashDir: string }): ToolDefinition<any, any>[] {
  const list = defineTool({
    id: "fs.list",
    title: "List folder",
    description: "List files and folders inside an authorized folder.",
    category: "filesystem",
    input: z.object({ path: AbsPath, includeHidden: z.boolean().default(false) }),
    risk: "read",
    timeoutMs: 10_000,
    summarize: (i) => `List ${i.path}`,
    checkScope: (i, s) => checkPathInRoots(i.path, s.allowedRoots),
    async execute(i) {
      const entries = await readdir(i.path, { withFileTypes: true });
      const out = [];
      for (const e of entries.slice(0, 1000)) {
        if (!i.includeHidden && e.name.startsWith(".")) continue;
        const full = path.join(i.path, e.name);
        const st = await stat(full).catch(() => undefined);
        out.push({ name: e.name, path: full, type: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other", size: st?.size ?? null, modifiedAt: st?.mtime.toISOString() ?? null });
      }
      return { path: i.path, entries: out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1)), truncated: entries.length > 1000 };
    },
  });

  const read = defineTool({
    id: "fs.read",
    title: "Read file",
    description: "Read a UTF-8 text file inside an authorized folder. Binary files and credential files are refused.",
    category: "filesystem",
    input: z.object({ path: AbsPath, maxBytes: z.number().int().min(1).max(10_000_000).optional() }),
    risk: "read",
    timeoutMs: 10_000,
    summarize: (i) => `Read ${i.path}`,
    checkScope: (i, s) => checkPathInRoots(i.path, s.allowedRoots),
    async execute(i, ctx) {
      const limit = Math.min(i.maxBytes ?? ctx.permissions.maxFileReadBytes, ctx.permissions.maxFileReadBytes);
      const st = await stat(i.path);
      if (!st.isFile()) throw new NullError("not_a_file", "Path is not a file.");
      const fh = await open(i.path, "r");
      try {
        const buf = Buffer.alloc(Math.min(limit, st.size));
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        const slice = buf.subarray(0, bytesRead);
        if (slice.includes(0)) throw new NullError("binary_file", "This looks like a binary file; only text files can be read.");
        return { path: i.path, size: st.size, truncated: st.size > bytesRead, content: slice.toString("utf8") };
      } finally {
        await fh.close();
      }
    },
  });

  const search = defineTool({
    id: "fs.search",
    title: "Search files",
    description: "Find files whose name contains the query inside an authorized folder (skips node_modules, .git, build output).",
    category: "filesystem",
    input: z.object({ root: AbsPath, query: z.string().min(1).max(200), maxResults: z.number().int().min(1).max(500).default(100) }),
    risk: "read",
    timeoutMs: 20_000,
    summarize: (i) => `Search "${i.query}" in ${i.root}`,
    checkScope: (i, s) => checkPathInRoots(i.root, s.allowedRoots),
    async execute(i, ctx) {
      const q = i.query.toLowerCase();
      const results: Array<{ path: string; type: "file" | "dir" }> = [];
      let scanned = 0;
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 12 || results.length >= i.maxResults || ctx.signal.aborted || scanned > 50_000) return;
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
          scanned++;
          if (results.length >= i.maxResults) return;
          if (e.isSymbolicLink()) continue;
          const full = path.join(dir, e.name);
          if (e.name.toLowerCase().includes(q)) results.push({ path: full, type: e.isDirectory() ? "dir" : "file" });
          if (e.isDirectory() && !SKIP_DIRS.has(e.name)) await walk(full, depth + 1);
        }
      };
      await walk(i.root, 0);
      return { root: i.root, query: i.query, results, scanned, truncated: results.length >= i.maxResults };
    },
  });

  const write = defineTool({
    id: "fs.write",
    title: "Write file",
    description: "Create a text file inside an authorized folder. Refuses to overwrite unless overwrite=true (which is a destructive action requiring typed confirmation).",
    category: "filesystem",
    input: z.object({ path: AbsPath, content: z.string().max(5_000_000), overwrite: z.boolean().default(false) }),
    risk: (i) => (i.overwrite ? "destructive" : "write"),
    timeoutMs: 15_000,
    summarize: (i) => `${i.overwrite ? "Overwrite" : "Create"} ${i.path} (${i.content.length} chars)`,
    checkScope: (i, s) => checkPathInRoots(i.path, s.allowedRoots),
    async execute(i) {
      await mkdir(path.dirname(i.path), { recursive: true });
      if (i.overwrite) {
        const existing = await stat(i.path).catch(() => undefined);
        if (existing) await backupToTrash(i.path, opts.trashDir);
      }
      try {
        await writeFile(i.path, i.content, { encoding: "utf8", flag: i.overwrite ? "w" : "wx" });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new NullError("exists", "File already exists. NULL never overwrites without explicit permission.", 409);
        throw err;
      }
      return { path: i.path, bytes: Buffer.byteLength(i.content) };
    },
  });

  const mkdirTool = defineTool({
    id: "fs.mkdir",
    title: "Create folder",
    description: "Create a folder inside an authorized folder.",
    category: "filesystem",
    input: z.object({ path: AbsPath }),
    risk: "write",
    summarize: (i) => `Create folder ${i.path}`,
    checkScope: (i, s) => checkPathInRoots(i.path, s.allowedRoots),
    async execute(i) {
      await mkdir(i.path, { recursive: true });
      return { path: i.path };
    },
  });

  const move = defineTool({
    id: "fs.move",
    title: "Move / rename",
    description: "Move or rename a file or folder within authorized folders. Never replaces an existing destination.",
    category: "filesystem",
    input: z.object({ from: AbsPath, to: AbsPath }),
    risk: "write",
    summarize: (i) => `Move ${i.from} → ${i.to}`,
    checkScope: (i, s) => checkAll([i.from, i.to], s.allowedRoots),
    async execute(i) {
      if (await stat(i.to).catch(() => undefined)) throw new NullError("exists", "Destination already exists.", 409);
      await mkdir(path.dirname(i.to), { recursive: true });
      await rename(i.from, i.to);
      return { from: i.from, to: i.to };
    },
  });

  const trash = defineTool({
    id: "fs.trash",
    title: "Move to NULL trash",
    description: "Remove a file or folder by moving it into NULL's recoverable trash. NULL never permanently deletes user data.",
    category: "filesystem",
    input: z.object({ path: AbsPath }),
    risk: "destructive",
    summarize: (i) => `Move ${i.path} to NULL trash (recoverable)`,
    checkScope: async (i, s) => {
      const r = await checkPathInRoots(i.path, s.allowedRoots);
      if (!r.ok) return r;
      if (s.allowedRoots.some((root) => path.resolve(root) === path.resolve(i.path))) return { ok: false, reason: "An authorized root folder itself cannot be trashed." };
      return r;
    },
    async execute(i) {
      const dest = await backupToTrash(i.path, opts.trashDir, true);
      return { path: i.path, trashedTo: dest };
    },
  });

  return [list, read, search, write, mkdirTool, move, trash];
}

async function backupToTrash(p: string, trashDir: string, move = false): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(trashDir, stamp, path.basename(p));
  await mkdir(path.dirname(dest), { recursive: true });
  if (move) {
    try {
      await rename(p, dest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
      await cp(p, dest, { recursive: true });
      await rm(p, { recursive: true });
    }
  } else {
    await cp(p, dest, { recursive: true });
  }
  return dest;
}
