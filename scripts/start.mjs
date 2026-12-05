// One-command start: rebuild if the code changed since the last build, then run the server
// with the web app and open it in the browser. Used by `pnpm start` and NULL.cmd.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDist = path.join(root, "apps", "web", "dist");
const serverBundle = path.join(root, "apps", "server", "dist", "server.mjs");
const stampFile = path.join(root, "apps", "server", "dist", ".build-stamp");
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function codeVersion() {
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "apps", "packages"], { cwd: root, encoding: "utf8" }).trim();
    return dirty ? null : head; // local edits: always rebuild
  } catch {
    return null;
  }
}

const version = codeVersion();
const built = existsSync(path.join(webDist, "index.html")) && existsSync(serverBundle);
if (!built || !version || !existsSync(stampFile) || readFileSync(stampFile, "utf8") !== version) {
  console.log("Building NULL (only after an update; takes a moment)...");
  execFileSync(pnpm, ["build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (version) writeFileSync(stampFile, version);
}

const port = process.env.NULL_PORT ?? "4317";
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", serverBundle], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, NULL_STATIC_DIR: process.env.NULL_STATIC_DIR ?? webDist },
});
server.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.kill(sig));

if (!process.env.NULL_NO_BROWSER) {
  for (let i = 0; i < 60; i++) {
    const up = await fetch(`${url}/api/health`).then((r) => r.ok, () => false);
    if (up) {
      console.log(`\nNULL is running at ${url}. Keep this window open; close it to stop NULL.\n`);
      const [cmd, args] =
        process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
      spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}
