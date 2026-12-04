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

## Quick start (server + web)

Requirements: **Node.js 22+**, **pnpm 10**, and optionally
[Ollama](https://ollama.com) with a model pulled (`ollama pull llama3.2`).

```bash
pnpm install
pnpm dev:server     # NULL server on http://127.0.0.1:4317 (prints where the API token is)
pnpm dev:web        # web app on http://localhost:5173
```

Open the web app, go to any section that needs the server, and enter the server address
and the token from `~/.null/api-token`. The token is stored in that browser only.

Then:

1. **Models**: NULL lists the models Ollama really has. Add a cloud provider if you want
   one; its API key is encrypted on the server and never sent back to the browser.
2. **Settings → Permissions**: add the folders NULL may work in. By default it may
   touch none.
3. **Assistant**: ask "what's in notes.txt in my project folder?". NULL proposes `fs.read`;
   you approve it, and the result goes back to the model.

### Single process

```bash
pnpm build
NULL_STATIC_DIR="$PWD/apps/web/dist" pnpm --filter @null/server start
```

The server then also serves the web app on the same origin.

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
| `pnpm test:e2e` | Playwright end-to-end tests against the real server and web build |
| `pnpm test:desktop` | Rust tests for the desktop shell |
| `pnpm typecheck` | TypeScript across the workspace |
| `pnpm build` | builds server and web |
| `pnpm audit:deps` | dependency vulnerability audit |

## Documentation

* [`ARCHITECTURE.md`](ARCHITECTURE.md): design, action pipeline, routing, storage, phases
* [`SECURITY.md`](SECURITY.md): threat model, guarantees, reporting
* [`docs/API.md`](docs/API.md): HTTP API reference
* [`docs/STATUS.md`](docs/STATUS.md): what is implemented, partial or missing
* [`CONTRIBUTING.md`](CONTRIBUTING.md): development workflow and rules
