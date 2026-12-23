---
name: 'test-writing'
description: 'Use when writing or running tests in the BabyPanda repo. Covers bun:test conventions, the @baby-panda/db mock.module idiom, the isolated-database helper, file placement, formatting differences, and focused-run commands.'
disable-model-invocation: false
---

# Writing tests

- Framework: `bun:test` everywhere — `import { describe, expect, test, mock, beforeEach, afterEach } from 'bun:test'`.
- No root `test` script and no CI test workflow; run `bun test` from a package dir or the repo root.
- `bun run --filter @baby-panda/cli test` is broken (references `ava`, which is not installed). Run CLI tests with `bun test`.

## Placement

Colocated `*.test.ts`:

- `packages/agent/*.test.ts`, `packages/cli/src/**/*.test.ts(x)`
- `packages/db/src/tests/`, `packages/server/src/tests/`, `packages/utils/src/test/`

## Mocking (required for @baby-panda/db)

`@baby-panda/db` opens real SQLite at import time, so mock it BEFORE importing the module under test, then load the module under test via top-level await:

```ts
mock.module('@baby-panda/db', () => ({
  /* every export: SQLSafeExecutor,
  runMigrations, CRUD fns, closeDatabase */
}));
const { X } = await import('./x');
```

Use `mock(() => ...)` for plain function stubs. Stub the LLM endpoint with `Bun.serve` returning SSE (`data: {...}\n\n` … `data: [DONE]\n\n`). Capture agent events with `agent.on(ContentType.X, handler)` and assert on persisted messages / session updates (see `packages/agent/agent.test.ts`).

## Real DB behavior

Use `runInFreshProcess(home, body)` + `temporaryHome()` from `packages/db/src/tests/isolatedDatabase.ts` (spawns `bun -e` with a temp `HOME` and `IN_DEV_MODE=false`, JSON over stdout). Dispose temp homes in `afterEach`.

## Formatting

- Most packages: root Prettier 3.x (2 spaces, single quotes, printWidth 100).
- `packages/cli`: tabs + Prettier 2.8.7 + `@vdemedes/prettier-config`. Match the package you're editing.

## Commands

```bash
bun test packages/<pkg>/<path>.test.ts   # focused file
bun test -t '<test name>'                # focused by name
bun test                                 # full suite (package dir or root)
bun run --filter <pkg> type-check        # type-check
```

No real DB or network in tests; use `mkdtempSync`/`tmpdir` for temp dirs and deterministic stubs.
