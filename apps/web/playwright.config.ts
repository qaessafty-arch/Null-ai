import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run the real stack: the NULL server (real SQLite, real permission
 * engine, real tools) + the production web build. Only the model is replaced, by a
 * small test server that speaks the Ollama wire protocol (e2e/fixtures/model-server.mjs).
 */
process.env.NULL_E2E_RUN ??= String(Date.now());
const runDir = path.join(os.tmpdir(), `null-e2e-${process.env.NULL_E2E_RUN}`);
export const E2E = {
  token: "e2e-token-0123456789abcdef",
  server: "http://127.0.0.1:4318",
  web: "http://127.0.0.1:4174",
  root: path.join(runDir, "workspace"),
  file: path.join(runDir, "workspace", "hello.txt"),
};
mkdirSync(E2E.root, { recursive: true });
writeFileSync(E2E.file, "hello from e2e\n");

const chromium = { launchOptions: { executablePath: process.env.NULL_E2E_CHROMIUM ?? "/opt/pw-browsers/chromium" } };

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: E2E.web, ...chromium },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], ...chromium, viewport: { width: 1440, height: 900 } }, testIgnore: /mobile\.spec\.ts/ },
    { name: "mobile", use: { ...devices["Pixel 7"], ...chromium }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: [
    {
      command: "node e2e/fixtures/model-server.mjs",
      url: "http://127.0.0.1:11999/api/tags",
      env: { PORT: "11999", E2E_FILE: E2E.file },
      reuseExistingServer: false,
    },
    {
      command: "pnpm --dir ../server exec tsx src/main.ts",
      url: `${E2E.server}/api/health`,
      env: {
        NULL_PORT: "4318",
        NULL_DATA_DIR: path.join(runDir, "data"),
        NULL_API_TOKEN: E2E.token,
        NULL_ALLOWED_ORIGINS: E2E.web,
        OLLAMA_URL: "http://127.0.0.1:11999",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm exec vite build && pnpm exec vite preview --host 127.0.0.1 --port 4174 --strictPort",
      url: E2E.web,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
