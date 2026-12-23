# BABYPANDA.md

Guidance for agents and developers working on this repo. Facts and commands
only — multi-step procedures live in `.babypanda/skills/`. Keep this file
under ~200 lines.

## Project overview

BabyPanda is a local-first terminal coding agent: an Ink/React TUI talks over
WebSocket to a Hono server that hosts a streaming LLM agent loop (NVIDIA NIM
provider only). Native filesystem/shell/web/image tools, MCP client, subagent
delegation, and persistent conversation history with compaction in SQLite
(Drizzle ORM). MIT license.

## Monorepo map

Bun workspaces under `packages/*`, TypeScript ESM, strict mode.

| Package              | Role                                                            | Entry point                    |
| -------------------- | --------------------------------------------------------------- | ------------------------------ |
| `@baby-panda/cli`    | Ink TUI, session startup, permissions, streamed rendering       | `packages/cli/src/cli.tsx`     |
| `@baby-panda/server` | Hono HTTP + WebSocket routes, agent lifecycle, event forwarding | `packages/server/src/index.ts` |
| `@baby-panda/agent`  | NIM chat client, agent loop, tool execution, memory, compaction | `packages/agent/index.ts`      |
| `@baby-panda/db`     | Drizzle schema, SQLite connection, embedded migrations          | `packages/db/src/index.ts`     |
| `@baby-panda/types`  | Shared Zod schemas and enums (roles, WS events, tool schemas)   | `packages/types/src/index.ts`  |
| `@baby-panda/utils`  | Logging, skill/MCP store helpers, DB↔agent message conversion   | `packages/utils/index.ts`      |
| `web`                | Landing page SPA (Vite + React + Tailwind)                      | `packages/web`                 |

## Commands

All scripts live in `package.json` files — read them for exact commands:

- Root `package.json` — workspace scripts: `type-check`, `lint`, `format`, `compile`.
- `packages/<pkg>/package.json` — per-package `dev`, `test`, `type-check` scripts.
- `packages/db/package.json` — `generate`, `migrate-dev`, `migrate-production`.

Setup: install workspace deps with Bun, then copy `.env.example` to `.env`
(`IN_DEV_MODE=false`, optional `BABY_PANDA_PORT`).

Test facts not visible in `package.json`:

- There is no root `test` script and no CI test workflow; tests are colocated
  `*.test.ts` files run with `bun test`.
- `bun run --filter @baby-panda/cli test` is broken (references `ava`, which is
  not installed). Run CLI tests with `bun test` instead.
- Conventions and focused-run commands: see the `test-writing` skill.

## Database

- Schema: `packages/db/src/db/schema.ts` (Drizzle `sqliteTable`).
- DB file: `~/.babypanda/db/db.db`; tests use `db.test.db` via `IN_DEV_MODE=true`.
- Runtime migrations are the embedded strings in `packages/db/src/migrations.ts`
  (the runtime source of truth), applied by `runMigrations()` at CLI startup and
  tracked in `babypanda_migrations`. Generated drizzle output must be copied
  into `migrations.ts` — see the `db-migration` skill.

## Conventions

- ESM + strict TypeScript; path aliases from `tsconfig.base.json` (e.g. `@agent/*`).
- Validate all external input with Zod schemas in `packages/types` (tool args,
  WS payloads, DB records). Never pass unvalidated JSON across WS/DB boundaries.
- Tool calls flow: Zod schema (`types`) → `baseTools` entry
  (`agent/config/tools.ts`) → `invokeNativeTool` switch
  (`agent/tools/executor.ts`) → impl in `agent/tools/`.
- WS events flow: `WsEventTypeSchema` enum (`types`) → server `webSocket.ts`
  (`babyPanda.on` / `onMessage` switch) → CLI `context/WebSocket.tsx`
  (`onmessage` switch). A missing case on either side silently drops the event.
- Tool permissions: mutating/shell tools go through `requestToolPermission`
  (`agent.ts`), surfaced as the `permission` WS event; CLI offers Allow /
  Don't Allow / Always Allow (`allowOnce` / `allowAlways`).
- Errors surface as `ContentType.error` events (rendered as a separate red
  stream); tool arg failures return `invalidArgs`. Don't swallow errors.
- Formatting: root Prettier 3.x (single quotes, semicolons, printWidth 100) for
  most packages; `packages/cli` uses its own Prettier 2.8.7 +
  `@vdemedes/prettier-config` (tabs). `.editorconfig` mandates tabs. Match the
  package you're editing.
- Sessions are keyed by `process.cwd()`; MCP config at `~/.babypanda/mcp.json`
  (global) and `<cwd>/.babypanda/mcp.json` (local).

## Documentation & architectural decisions

Treat docs as living documentation — update them in the same change as the code:

- User-facing behavior changes (CLI commands, shortcuts, settings, env vars)
  must update `docs/commands.md` / `docs/shortcut.md`.
- The typed docs site is a separate surface: add pages under
  `packages/web/src/docs/pages` (export a `DocPage`) and register the slug in
  `packages/web/src/docs/navigation.ts`.
- Significant or hard-to-reverse architectural decisions (new subsystems,
  protocol/schema changes, trade-offs) require an ADR in `docs/decisions/`,
  named `NNNN-<slug>.md` (4-digit zero-padded, next free number), following
  the format of ADR 0001:
  - Title: `# ADR <NNNN>: <Title>`
  - Metadata bullets: **Status** (e.g. `Accepted`), **Date**
    (`YYYY-MM-DD`, introduced in `<commit>`), **Scope** (affected
    packages/symbols)
  - Sections: `## Context`, `## Decision`, `## Alternatives considered`
    (each rejected option with a "Rejected:" rationale), `## Consequences`
    (**Positive:** / **Negative / cautions:**)
- Update this file when commands, layout, or conventions change, and audit it
  periodically for stale or contradictory instructions.

## Release process

- Tag `v*.*.*` → `.github/workflows/release.yml`: builds the CLI binary,
  smoke-tests `./packages/cli/bin/babypanda help`, publishes a GitHub release.
  See the `release-checklist` skill.
- Pushes to `main` touching `packages/web/**` → `deploy-web.yml` (GitHub Pages).

## Don'ts

- Never commit `.env` or API keys.
- Don't skip the `migrations.ts` step after `drizzle-kit generate`; don't
  hand-edit generated `packages/db/drizzle/*` folders or delete old migrations.
- Don't add a WS event type without handling it in both server and CLI switches.
- Don't widen `bypassPermissions` / `alwaysAllowBash` short-circuits.
- Don't claim tests/lint passed without running them.

## Skills

Project skills live in `.babypanda/skills/` (invoke with `/<name>` or let the
agent load them): `add-native-tool`, `db-migration`, `trace-ws-event`,
`test-writing`, `release-checklist`, `code-review-checklist`.
