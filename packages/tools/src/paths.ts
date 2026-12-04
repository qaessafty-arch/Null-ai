import { realpath } from "node:fs/promises";
import path from "node:path";
import type { ScopeResult } from "@null/core";

const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p);

/** Files that commonly hold credentials. Never readable through NULL, even inside an allowed root. */
const SENSITIVE = [
  /(^|[\\/])\.env(\.|$)/i,
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws([\\/]|$)/i,
  /(^|[\\/])\.gnupg([\\/]|$)/i,
  /(^|[\\/])id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|kdbx)$/i,
  /(^|[\\/])\.(npmrc|pypirc|netrc|git-credentials)$/i,
  /(^|[\\/])\.git[\\/]config$/i,
];

export function isSensitivePath(p: string): boolean {
  return SENSITIVE.some((re) => re.test(p));
}

/** Resolve symlinks for the longest existing prefix so new files can be checked too. */
async function realish(p: string): Promise<string> {
  const abs = path.resolve(p);
  let cur = abs;
  const rest: string[] = [];
  for (;;) {
    try {
      const real = await realpath(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function isInside(child: string, root: string): boolean {
  const rel = path.relative(norm(root), norm(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Validate that `p` (after resolving `..` and symlinks) is inside one of the
 * allowed roots. Defeats traversal (`../../etc`) and symlink escapes.
 */
export async function checkPathInRoots(p: string, roots: string[], opts: { allowSensitive?: boolean } = {}): Promise<ScopeResult> {
  if (!roots.length) return { ok: false, reason: "No folders are authorized yet. Add one in Settings → Permissions." };
  if (p.includes("\0")) return { ok: false, reason: "Invalid path." };
  if (!path.isAbsolute(p)) return { ok: false, reason: "Paths must be absolute." };
  const real = await realish(p);
  for (const root of roots) {
    const realRoot = await realish(root);
    if (isInside(real, realRoot)) {
      if (!opts.allowSensitive && isSensitivePath(real)) return { ok: false, reason: "This file may contain credentials and is blocked." };
      return { ok: true };
    }
  }
  return { ok: false, reason: `${p} is outside the authorized folders.` };
}

export async function checkAll(paths: string[], roots: string[]): Promise<ScopeResult> {
  for (const p of paths) {
    const r = await checkPathInRoots(p, roots);
    if (!r.ok) return r;
  }
  return { ok: true };
}
