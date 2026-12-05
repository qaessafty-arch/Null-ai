# NULL

**Build. Execute. Automate.**

NULL is a personal AI operating environment that runs on your computer. You chat with
a local model (Ollama) or any OpenAI-compatible endpoint. NULL can read files, run approved
scripts, work with git and run workflows, and **nothing touches your system until you
approve it**.

* **Local first.** Models, conversations and memory stay on your machine unless you
  configure a cloud provider. The Privacy panel lists what leaves, computed from your
  live settings.
* **The model proposes; you decide.** NULL has no shell tool. Every capability is a
  registered tool with a strict schema, a risk level and a folder scope. Writes need your
  approval, destructive actions need a typed confirmation, and everything is audited.
* **Emergency stop** halts every running action, stream and workflow at once.

What works today and what doesn't is tracked honestly in [`docs/STATUS.md`](docs/STATUS.md).

## Run it

Requirements: **Node.js 22+** and **pnpm 10**. For answers from a model you also need
[Ollama](https://ollama.com) running with at least one model (`ollama pull llama3.2:3b`)
or an OpenAI-compatible endpoint. Without one, NULL starts and works, and the Assistant
says that no model is online.

### Quick start (one window)

```bash
pnpm install
pnpm start
```

On Windows you can instead double-click **`NULL.cmd`** in the project folder. It builds
NULL the first time (and after each update), starts it and opens http://127.0.0.1:4317 in
your browser. Keep the window open while you use NULL; close it to stop. The first time,
paste the token from `~/.null/api-token` into the connect form.

### Option A: development (two terminals, hot reload)

```bash
pnpm install
pnpm dev:server     # terminal 1: API on http://127.0.0.1:4317
pnpm dev:web        # terminal 2: web app on http://localhost:5173
```

The server prints where its API token is: `~/.null/api-token`
(`%USERPROFILE%\.null\api-token` on Windows). Open http://localhost:5173, open
**Assistant**, and enter `http://127.0.0.1:4317` and the token. The connection is saved in
that browser only.

### Option B: one process (production build)

```bash
pnpm install
pnpm build
NULL_STATIC_DIR="$PWD/apps/web/dist" pnpm --filter @null/server start
```

PowerShell: `$env:NULL_STATIC_DIR="$PWD\apps\web\dist"; pnpm --filter @null/server start`

Open http://127.0.0.1:4317. The connect form already suggests that address; paste the
token from `~/.null/api-token`.

### First steps

1. **Models**: NULL lists the models your providers really report. Add a cloud provider
   if you want one (Add provider has one-step setups for Gemini, Groq, OpenRouter,
   Cloudflare Workers AI and OpenAI); its API key is encrypted on the server and never sent
   back to the browser. Pick a default profile (Automatic, Fast, Smart, Coding, Private or
   Offline). Models the provider reports as paid are used only when you choose them.
2. **Settings → Permissions**: add the folders NULL may work in. By default it may
   touch none.
3. **Assistant**: ask "what's in notes.txt in my project folder?". NULL proposes `fs.read`;
   you approve it, then press **Continue with results** to hand the result to the model.

### Desktop (Windows)

The Tauri app starts the server for you, keeps the vault key in the Windows Credential
Manager and adds a global emergency stop (**Ctrl+Shift+Backspace**). See
[`apps/desktop/README.md`](apps/desktop/README.md).

### Hosted web app

`vercel.json` and `netlify.toml` deploy the web app as a static PWA. A hosted copy holds no
credentials: it connects to *your* NULL server, so add its origin to
`NULL_ALLOWED_ORIGINS`. Without a server, Home, Memory (stored in the browser) and
Settings still work. Sections that need your computer say so instead of pretending.

## Configuration

All settings are environment variables; see [`.env.example`](.env.example).

## Repository

```
apps/
  server/     Fastify API: auth, chat streaming, actions, workflows, storage
  web/        React + Vite PWA, the 11 sections
  desktop/    Tauri 2 shell (Windows first)
packages/
  shared/     zod schemas: the API contract
  core/       event bus, permissions, tool registry, action engine
  ai/         Ollama + OpenAI-compatible adapters, model router
  tools/      filesystem, git, apps, scripts, system tools
  memory/     SQLite + IndexedDB stores, migrations
  automation/ workflow engine
  ui/         design tokens, primitives, NULL core
  config/     shared TypeScript config
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm test` | unit and integration tests (Vitest) |
| `pnpm test:e2e` | Playwright end-to-end tests against the real server and web build (needs Chromium; see CONTRIBUTING) |
| `pnpm test:desktop` | builds the server bundle, then the Rust tests for the desktop shell (incl. launching the real server) |
| `pnpm typecheck` | TypeScript across the workspace |
| `pnpm build` | builds server and web |
| `pnpm audit:deps` | npm dependency vulnerability audit (`cargo audit` in `apps/desktop/src-tauri` for Rust) |

## Documentation

* [`ARCHITECTURE.md`](ARCHITECTURE.md): design, action pipeline, routing, storage, phases
* [`SECURITY.md`](SECURITY.md): threat model, guarantees, reporting
* [`docs/API.md`](docs/API.md): HTTP API reference
* [`docs/STATUS.md`](docs/STATUS.md): what is implemented, partial or missing
* [`CONTRIBUTING.md`](CONTRIBUTING.md): development workflow and rules
