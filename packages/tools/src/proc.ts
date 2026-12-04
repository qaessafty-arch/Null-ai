import { spawn } from "node:child_process";
import { NullError } from "@null/shared";

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}

const MAX_OUTPUT = 200_000;

/**
 * Run a fixed executable with an argument array. `shell: false` always: arguments
 * are never interpreted by a shell, so no injection through metacharacters.
 */
export function runProcess(
  command: string,
  args: string[],
  opts: { cwd?: string; signal: AbortSignal; env?: Record<string, string>; timeoutMs?: number },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let stdout = "";
    let stderr = "";
    let truncated = false;
    const child = spawn(command, args, {
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const append = (which: "out" | "err", chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stdout.length + stderr.length + text.length > MAX_OUTPUT) {
        truncated = true;
        return;
      }
      if (which === "out") stdout += text;
      else stderr += text;
    };
    child.stdout.on("data", (c: Buffer) => append("out", c));
    child.stderr.on("data", (c: Buffer) => append("err", c));
    const kill = () => {
      if (child.exitCode === null) child.kill(process.platform === "win32" ? undefined : "SIGTERM");
      setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 2000).unref();
    };
    const onAbort = () => kill();
    opts.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err: NodeJS.ErrnoException) => {
      opts.signal.removeEventListener("abort", onAbort);
      reject(err.code === "ENOENT" ? new NullError("not_found", `Executable not found: ${command}`, 404) : err);
    });
    child.on("close", (code) => {
      opts.signal.removeEventListener("abort", onAbort);
      if (opts.signal.aborted) return reject(opts.signal.reason);
      resolve({ exitCode: code, stdout, stderr, truncated, durationMs: Date.now() - started });
    });
  });
}
