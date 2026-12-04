# Contributing to NULL

## Setup

```bash
pnpm install          # Node 22+, pnpm 10
pnpm typecheck
pnpm test
pnpm test:e2e         # needs a Chromium; see below
pnpm test:desktop     # needs Rust
```

E2E tests start everything themselves: a test model server, the NULL server (port 4318,
temporary data folder) and the production web build (port 4174). Set
`NULL_E2E_CHROMIUM=/path/to/chromium` if Playwright's bundled browser isn't installed.

## Rules

1. **No fake behaviour in product code.** No placeholder statistics, canned AI replies,
   simulated connections or execution results. When data is unavailable, show that it's
   unavailable. Test doubles live only in tests and `e2e/fixtures`.
2. **Don't claim what isn't built.** Update [`docs/STATUS.md`](docs/STATUS.md) in the same
   change that adds, limits or removes a feature.
3. **Security model first.** Anything that touches the computer is a registered tool in
   `packages/tools` with:
   * a zod input schema
   * a risk level
   * `checkScope`
   * tests for its denial paths

   No shell, no `eval`, no `shell: true`.
4. **The contract is `@null/shared`.** Change the zod schema first; the server parses
   with it and the UI types from it.
5. **Migrations are append-only.** Add a new numbered migration in
   `packages/memory/src/sqlite.ts`; never edit a released one.
6. **Tests with the change.** Bugs get a regression test that fails before the fix.

## Code style

* TypeScript strict, ES modules, `.ts` import extensions.
* Small modules with one responsibility. Comments explain *why*, not *what*.
* UI copy:
  * sentence case, plain verbs
  * errors say what happened and what to do next
  * buttons name the action ("Approve and run", not "OK")

## Commits and pull requests

* One logical change per commit, with a message that explains the reason.
* Pull requests describe:
  * what changed
  * how it was tested
  * any STATUS or SECURITY impact
