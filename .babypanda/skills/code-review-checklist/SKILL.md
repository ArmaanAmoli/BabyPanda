---
name: 'code-review-checklist'
description: 'Use when reviewing BabyPanda pull requests or diffs. Repo-specific criteria: Zod validation at boundaries, permission-flow safety, WS event consistency, embedded-migration completeness, error surfacing, tests, and known tooling pitfalls.'
disable-model-invocation: false
---

# Code review checklist

Repo-specific review criteria for BabyPanda (Bun monorepo, TS ESM).

## Boundaries & validation

- New tool args / WS payloads / DB records are validated with Zod schemas in `packages/types`. Flag any unvalidated JSON crossing WS or DB boundaries.

## Permissions & safety

- Tools that mutate state or run shell go through `requestToolPermission` (`packages/agent/agent.ts`) and the `permission` WS event flow.
- Flag any widening of `bypassPermissions` / `alwaysAllowBash` short-circuits.

## WS event consistency

- A new `WsEventType` / `ContentType` must be added to the discriminated union AND handled in both `packages/server/src/webSocket.ts` and `packages/cli/src/context/WebSocket.tsx`. A missing case silently drops events.

## Database

- Schema changes include the embedded `packages/db/src/migrations.ts` entry (the runtime source of truth), not just the `drizzle/` folder.
- Added columns are nullable or defaulted; no hand-edited or reordered migrations.

## Errors

- Tool failures surface as `ContentType.error` / `invalidArgs`, not swallowed. Error events render as a separate red stream.

## Tests

- `bun:test`, colocated `*.test.ts`; `@baby-panda/db` mocked via `mock.module` BEFORE importing the module under test.
- New tools/events have `packages/agent/agent.test.ts` coverage.
- Remember `bun run --filter @baby-panda/cli test` is broken (no `ava`); CLI tests run via `bun test`.

## Tooling

- `packages/cli` uses tabs + Prettier 2.8.7; other packages use root Prettier (2 spaces, single quotes, printWidth 100). Flag cross-package formatting drift.
- Verify the author actually ran `bun run type-check`, `bun run lint`, and the relevant tests — don't accept claims without evidence.
