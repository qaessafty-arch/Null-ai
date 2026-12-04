import { spawn } from "node:child_process";
import { z } from "zod";
import { defineTool, type ToolDefinition } from "@null/core";
import { NullError, type PermissionSettings } from "@null/shared";
import { checkPathInRoots } from "./paths.ts";
import { runProcess } from "./proc.ts";
import { SystemMonitor } from "./system.ts";

/**
 * Apps and scripts are referenced by *id* only. The executable and its arguments
 * come from the user's allowlist in Settings, never from the model.
 */
export function execTools(monitor: SystemMonitor): ToolDefinition<any, any>[] {
  const findApp = (s: PermissionSettings, id: string) => s.allowedApps.find((a) => a.id === id);
  const findScript = (s: PermissionSettings, id: string) => s.approvedScripts.find((a) => a.id === id);

  const launch = defineTool({
    id: "apps.launch",
    title: "Open application",
    description: "Open an application from the user's approved list, optionally with a file/folder path inside an authorized folder.",
    category: "apps",
    input: z.object({ appId: z.string().regex(/^[a-z0-9-]{1,40}$/), path: z.string().max(4096).optional() }),
    risk: "write",
    summarize: (i) => `Open app "${i.appId}"${i.path ? ` with ${i.path}` : ""}`,
    async checkScope(i, s) {
      const app = findApp(s, i.appId);
      if (!app) return { ok: false, reason: `"${i.appId}" is not in your approved applications.` };
      if (i.path) {
        if (!app.acceptsPath) return { ok: false, reason: `${app.name} is not configured to open paths.` };
        return checkPathInRoots(i.path, s.allowedRoots);
      }
      return { ok: true };
    },
    async execute(i, ctx) {
      const app = findApp(ctx.permissions, i.appId)!;
      const args = [...app.args, ...(i.path ? [i.path] : [])];
      await new Promise<void>((resolve, reject) => {
        const child = spawn(app.command, args, { shell: false, detached: true, stdio: "ignore", windowsHide: false });
        child.once("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new NullError("not_found", `Executable not found: ${app.command}`) : err));
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
      return { launched: app.name };
    },
  });

  const runScript = defineTool({
    id: "scripts.run",
    title: "Run approved script",
    description: "Run one of the user's pre-approved scripts by id. Arbitrary commands are not supported.",
    category: "scripts",
    input: z.object({ scriptId: z.string().regex(/^[a-z0-9-]{1,40}$/) }),
    risk: (i, s) => findScript(s, i.scriptId)?.risk ?? "write",
    timeoutMs: 3_600_000,
    summarize: (i) => `Run approved script "${i.scriptId}"`,
    async checkScope(i, s) {
      const sc = findScript(s, i.scriptId);
      if (!sc) return { ok: false, reason: `"${i.scriptId}" is not an approved script.` };
      if (sc.cwd) return checkPathInRoots(sc.cwd, s.allowedRoots);
      return { ok: true };
    },
    async execute(i, ctx) {
      const sc = findScript(ctx.permissions, i.scriptId)!;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(new NullError("timeout", `Script exceeded ${sc.timeoutMs} ms`)), sc.timeoutMs);
      const onAbort = () => ac.abort(ctx.signal.reason);
      ctx.signal.addEventListener("abort", onAbort, { once: true });
      try {
        return await runProcess(sc.command, sc.args, { ...(sc.cwd ? { cwd: sc.cwd } : {}), signal: ac.signal });
      } finally {
        clearTimeout(timer);
        ctx.signal.removeEventListener("abort", onAbort);
      }
    },
  });

  const info = defineTool({
    id: "system.info",
    title: "System information",
    description: "Read CPU, memory, storage, OS and uptime information.",
    category: "system",
    input: z.object({}),
    risk: "read",
    summarize: () => "Read system information",
    execute: () => monitor.stats(),
  });

  return [launch, runScript, info];
}
