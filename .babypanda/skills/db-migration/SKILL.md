---
name: 'db-migration'
description: 'Use when changing the BabyPanda SQLite schema (adding tables or columns), applying migrations, or debugging database persistence. Covers Drizzle schema edits, drizzle-kit generate, and the embedded migrations.ts file that the runtime actually uses.'
disable-model-invocation: false
---

# Database migration

Critical nuance: the runtime does NOT use drizzle-kit's journal. It iterates the embedded SQL strings in `packages/db/src/migrations.ts` (the runtime source of truth), applied by `runMigrations()` in `src/index.db.ts`, tracked in the `babypanda_migrations` table, and invoked at CLI startup. After `generate`, you must copy the new SQL into `migrations.ts`.

## Layout

- Schema: `packages/db/src/db/schema.ts` (Drizzle `sqliteTable`: `Session`, `Message`, `ApiKeys`).
- drizzle config: `packages/db/drizzle.config.ts` (out `./drizzle`, dialect sqlite).
- Generated migrations: `packages/db/drizzle/<timestamp>_<name>/{migration.sql,snapshot.json}`.
- Embedded runtime migrations: `packages/db/src/migrations.ts`.
- DB file: `~/.babypanda/db/db.db`; tests use `db.test.db` via `IN_DEV_MODE=true`.
- Client: `src/index.db.ts` (`drizzle-orm/bun-sqlite` + `bun:sqlite`); public API `src/index.ts` wraps `methods.ts` with `SQLSafeExecutor` + `logError`.

## Steps

1. Edit `packages/db/src/db/schema.ts`. Added columns must be nullable or have a default so legacy rows survive.
2. From repo root: `bun run --filter @baby-panda/db generate` → creates `packages/db/drizzle/<timestamp>_<name>/`.
3. Add a matching entry to the `migrations` array in `packages/db/src/migrations.ts` (copy statements from `migration.sql`; use a `run:` function for data transforms, e.g. `20261219000000_image_data_urls_to_blobs`). Do not skip this step.
4. Apply: `bun run --filter @baby-panda/db migrate-production` (db.db) and/or `bun run --filter @baby-panda/db migrate-dev` (db.test.db). App startup also runs `runMigrations()`.
5. Add data access in `packages/db/src/methods.ts`; re-export via `src/index.ts` (wrapped) if public.
6. Test in `packages/db/src/tests/*.test.ts` using `runInFreshProcess` / `temporaryHome` from `isolatedDatabase.ts`; run `bun test packages/db/src/tests/<file>.test.ts`.

## Don'ts

- Don't hand-edit generated `packages/db/drizzle/*` folders or snapshots.
- Don't delete or reorder existing migrations.
- Don't rely on `drizzle-kit migrate` alone — the embedded `migrations.ts` is what the standalone binary runs.
