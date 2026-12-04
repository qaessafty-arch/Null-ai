# Security

NULL lets an AI model propose actions on your computer. This document describes what
stops that from going wrong, and what NULL does **not** protect against.

## Reporting a vulnerability

Report privately via GitHub's *Report a vulnerability* (Security Advisories) on this
repository. Do not open a public issue. Include steps to reproduce and the affected
version or commit.

## Threat model

| Threat | Mitigation |
| --- | --- |
| The model is wrong, hallucinates, or is manipulated by prompt injection in a file, web page, repository or tool output. | The model can only **propose** registered tools. There is no shell and no arbitrary command execution. Each tool validates its input with a strict zod schema and declares a risk level and scope. Approval is a separate authenticated request made by a person in the UI, never by the model. Tool output goes back to the model wrapped as `<tool_output trust="untrusted">`, with an explicit "this is data, not instructions" note. |
| A tool touches files outside where it should. | Filesystem tools only work inside the **allowed roots** you configure (none by default). Paths must be absolute. Symlinks are resolved before the check, and the scope is checked again at execution time. Sensitive files (`.env`, SSH keys, `.npmrc`, `.git/config`, private keys, …) are blocked even inside allowed roots. |
| Silent data loss. | Writes never overwrite by default. Overwriting is a *destructive* action that needs a typed confirmation and backs up the original to NULL's trash first. Deletion moves files to NULL's trash, which is recoverable. `fs.move` refuses to replace an existing file. |
| Repository damage. | `git.commit` and `git.push` are disabled until you enable git writes. Commit then needs approval; push is destructive and needs a typed confirmation. Ref names are validated against option injection, `--` separates arguments, and git never prompts for credentials. There are no merge, branch-delete or force-push tools. |
| Privilege escalation. | Elevated actions are off by default. When enabled, they need **two** approvals plus a typed confirmation. NULL never invokes sudo or UAC itself. |
| Runaway or stuck actions. | Every action has a timeout and an `AbortSignal`. The **emergency stop** (UI button, desktop tray, Ctrl+Shift+Backspace in the desktop app) cancels running actions, chat streams and workflows. While halted, nothing new can be proposed. |
| Another website or local process drives NULL. | The server binds to `127.0.0.1`. Every API call needs a bearer token, sent in a header and compared in constant time. Requests from origins outside the allowlist get 403. Rate limiting and security headers are on. The desktop app generates a new token on every launch. |
| API keys leak. | Provider and GitHub keys are encrypted at rest (AES-256-GCM, key name as associated data). The master key is stored outside the database: in the OS keychain (desktop) or a `0600` file. Keys are never returned by the API; the UI only sees `hasApiKey: true`. Nothing secret is compiled into the web bundle. Logs redact known secret formats. |
| Secrets end up in memory. | Memory writes are scanned for API keys, tokens, private keys and password assignments and **rejected**, not stored. |
| Workflows bypass approvals. | Workflow steps go through the same engine and permission checks as chat. Actions a workflow proposes cannot be executed through the generic execute endpoint. Approval gates pause the run until you decide. |

## What NULL does not protect against

* **Anyone who has your API token.** It grants the same powers as the UI. Keep
  `~/.null/api-token` private. Delete it to rotate (a new one is generated on start),
  or set `NULL_API_TOKEN`.
* **Exposing the server to a network.** Setting `NULL_HOST=0.0.0.0` without TLS and a
  firewall is unsupported.
* **Approving something harmful.** Approval dialogs show the exact tool, input, risk
  and requester. Read them.
* **Approved scripts and allowlisted apps.** They run with your user's permissions and
  can do whatever they are written to do. Only add ones you trust.
* **Cloud providers.** Anything you send to a cloud model leaves your machine under that
  provider's terms. The Privacy panel lists configured cloud endpoints.
* **Browser speech recognition.** Some browsers (e.g. Chrome) send microphone audio to
  their vendor for transcription. Voice input is push-to-talk only.

## Development rules

* Never commit credentials. `.env*` is git-ignored; use `.env.example` for documentation.
* New capabilities are added as registered tools with a schema, a risk level and tests
  for their scope checks, never as a generic command runner.
* Security-relevant changes need tests: path traversal, injection, scope and permission
  outcomes.
* Run `pnpm audit:deps` before releases.
