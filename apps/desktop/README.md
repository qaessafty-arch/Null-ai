# NULL desktop (Tauri 2)

The desktop app is a thin native shell around the same server and web UI used
everywhere else. It adds what a browser can't:

* **Starts the NULL server locally** on `127.0.0.1` with a free port and a fresh
  random API token every launch. The token reaches the UI over Tauri IPC
  (`server_connection`), so it never appears in a URL, file or bundle.
* **Keeps the vault master key in the OS keychain** (Windows Credential Manager,
  macOS Keychain, Secret Service on Linux), passed to the server as
  `NULL_MASTER_KEY`. Without it, cloud API keys in the database can't be decrypted.
* **Global emergency stop** that works when the window is hidden or frozen:
  the tray menu's *Emergency stop*, or **Ctrl+Shift+Backspace**.
* Stops the server when the app exits.

The webview gets `core:default` permissions only. It reaches your computer
exclusively through the server's permission engine (approvals, scopes, audit),
never through Tauri plugins.

## Layout

| Path | What |
| --- | --- |
| `src-tauri/core` | `null-desktop-core`: launch config, per-launch token, loopback HTTP client, health wait, emergency stop. Pure std, tested on every OS. |
| `src-tauri/src/lib.rs` | Tauri app: keychain, tray, shortcut, IPC commands, server lifecycle. |
| `src-tauri/tauri.conf.json` | Window, CSP, bundle (NSIS + MSI), bundled `server/server.mjs`. |
| `src-tauri/capabilities` | Webview permissions (`core:default`). |

## Build on Windows

Requirements: Node.js 22+, pnpm 10, Rust (MSVC toolchain), and the WebView2
runtime (preinstalled on Windows 10/11). See the
[Tauri prerequisites](https://tauri.app/start/prerequisites/).

```powershell
pnpm install
pnpm build:desktop        # builds server + web, then the installer
# installers: apps/desktop/src-tauri/target/release/bundle/{nsis,msi}/
pnpm dev:desktop          # development with hot reload
```

**Runtime requirement:** the app runs the server with the **Node.js 22+ found on
PATH** (or `NULL_NODE=<path to node.exe>`). If none is found, the UI shows the
exact error instead of starting. Bundling a Node runtime as a sidecar is not done yet
(see `docs/STATUS.md`).

Optional: `OLLAMA_URL` overrides the Ollama address (default `http://127.0.0.1:11434`).

## Tests

```bash
pnpm test:desktop                                   # unit tests (any OS)
NULL_SERVER_BUNDLE=$PWD/apps/server/dist/server.mjs pnpm test:desktop
                                                    # + launches the real server bundle
```

In the Linux CI container, the Tauri crate is verified with
`cargo check --target x86_64-pc-windows-msvc` (WebKitGTK isn't installed there, so
a native Linux build can't link).
