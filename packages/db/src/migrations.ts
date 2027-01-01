import type { Database } from 'bun:sqlite';
import { migrateImageDataUrlsToBlobs } from './imageMigration';
import { dropIsAsyncColumn } from './isAsyncMigration';

/**
 * Embedded database migrations.
 *
 * These are the SQL migration files from packages/db/drizzle/, embedded as
 * strings so the standalone binary can run them without needing the
 * filesystem or drizzle-kit. Each entry is one migration file's full SQL
 * (already split on `--> statement-breakpoint` into individual statements).
 *
 * Migrations are ordered by directory name (timestamp prefix), oldest first.
 */

export type Migration = {
  name: string;
  statements: string[];
  /**
   * Optional non-SQL data transform executed instead of `statements`, for
   * migrations that need application logic (decoding data URLs, writing
   * blobs) which pure SQL cannot express. Receives the raw SQLite client.
   */
  run?: (client: Database) => Promise<void> | void;
};

export const migrations: Migration[] = [
  {
    name: '20260920234953_Init',
    statements: [
      `CREATE TABLE IF NOT EXISTS \`api_keys\` (
\t\`provider\` text,
\t\`endpoint\` text,
\t\`key\` text PRIMARY KEY
);`,
      `CREATE TABLE IF NOT EXISTS \`compaction_results\` (
\t\`session_id\` text,
\t\`created_at\` integer,
\t\`content\` text,
\tCONSTRAINT \`compaction_results_pk\` PRIMARY KEY(\`session_id\`, \`created_at\`),
\tCONSTRAINT \`fk_compaction_results_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`)
);`,
      `CREATE TABLE IF NOT EXISTS \`message\` (
\t\`message_index\` integer,
\t\`session_id\` text,
\t\`created_at\` text DEFAULT CURRENT_TIMESTAMP,
\t\`content\` text,
\t\`role\` text,
\tCONSTRAINT \`message_pk\` PRIMARY KEY(\`message_index\`, \`session_id\`),
\tCONSTRAINT \`fk_message_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`)
);`,
      `CREATE TABLE IF NOT EXISTS \`session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` text DEFAULT CURRENT_TIMESTAMP,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0,
\t\`tokens_in_context_window\` integer DEFAULT 0,
\t\`project_directory\` text
);`,
    ],
  },
  {
    name: '20260921002840_timestamp_number',
    statements: [
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_message\` (
\t\`message_index\` integer,
\t\`session_id\` text,
\t\`created_at\` integer DEFAULT 1789950520329,
\t\`content\` text,
\t\`role\` text,
\tCONSTRAINT \`message_pk\` PRIMARY KEY(\`message_index\`, \`session_id\`),
\tCONSTRAINT \`fk_message_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`)
);`,
      `INSERT INTO \`__new_message\`(\`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\`) SELECT \`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\` FROM \`message\`;`,
      `DROP TABLE \`message\`;`,
      `ALTER TABLE \`__new_message\` RENAME TO \`message\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer DEFAULT 1789950520329,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0,
\t\`tokens_in_context_window\` integer DEFAULT 0,
\t\`project_directory\` text
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `PRAGMA foreign_keys=ON;`,
    ],
  },
  {
    name: '20260924151948_is_tool_call_result_calssification_of_message',
    statements: [
      `ALTER TABLE \`message\` ADD \`is_tool_result\` integer DEFAULT false NOT NULL;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_message\` (
\t\`message_index\` integer,
\t\`session_id\` text,
\t\`created_at\` integer DEFAULT 1790263188401,
\t\`content\` text,
\t\`role\` text,
\t\`is_tool_result\` integer DEFAULT false NOT NULL,
\tCONSTRAINT \`message_pk\` PRIMARY KEY(\`message_index\`, \`session_id\`),
\tCONSTRAINT \`fk_message_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`)
);`,
      `INSERT INTO \`__new_message\`(\`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\`) SELECT \`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\` FROM \`message\`;`,
      `DROP TABLE \`message\`;`,
      `ALTER TABLE \`__new_message\` RENAME TO \`message\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer DEFAULT 1790263188401,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0,
\t\`tokens_in_context_window\` integer DEFAULT 0,
\t\`project_directory\` text
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `PRAGMA foreign_keys=ON;`,
    ],
  },
  {
    name: '20261006020940_cascade_for_messages_if_session_deletes',
    statements: [
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_message\` (
\t\`message_index\` integer,
\t\`session_id\` text,
\t\`created_at\` integer DEFAULT 1791252580781,
\t\`content\` text,
\t\`role\` text,
\t\`is_tool_result\` integer DEFAULT false NOT NULL,
\tCONSTRAINT \`message_pk\` PRIMARY KEY(\`message_index\`, \`session_id\`),
\tCONSTRAINT \`fk_message_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`) ON DELETE CASCADE
);`,
      `INSERT INTO \`__new_message\`(\`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\`, \`is_tool_result\`) SELECT \`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\`, \`is_tool_result\` FROM \`message\`;`,
      `DROP TABLE \`message\`;`,
      `ALTER TABLE \`__new_message\` RENAME TO \`message\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer DEFAULT 1791252580781,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0,
\t\`tokens_in_context_window\` integer DEFAULT 0,
\t\`project_directory\` text
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `PRAGMA foreign_keys=ON;`,
    ],
  },
  {
    name: '20261006024909_cascade_for_compaction_Summary',
    statements: [
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_message\` (
\t\`message_index\` integer,
\t\`session_id\` text,
\t\`created_at\` integer DEFAULT 1791254949952,
\t\`content\` text,
\t\`role\` text,
\t\`is_tool_result\` integer DEFAULT false NOT NULL,
\tCONSTRAINT \`message_pk\` PRIMARY KEY(\`message_index\`, \`session_id\`),
\tCONSTRAINT \`fk_message_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`) ON DELETE CASCADE
);`,
      `INSERT INTO \`__new_message\`(\`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\`, \`is_tool_result\`) SELECT \`message_index\`, \`session_id\`, \`created_at\`, \`content\`, \`role\`, \`is_tool_result\` FROM \`message\`;`,
      `DROP TABLE \`message\`;`,
      `ALTER TABLE \`__new_message\` RENAME TO \`message\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer DEFAULT 1791254949952,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0,
\t\`tokens_in_context_window\` integer DEFAULT 0,
\t\`project_directory\` text
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_compaction_results\` (
\t\`session_id\` text,
\t\`created_at\` integer,
\t\`content\` text,
\tCONSTRAINT \`compaction_results_pk\` PRIMARY KEY(\`session_id\`, \`created_at\`),
\tCONSTRAINT \`fk_compaction_results_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`) ON DELETE CASCADE
);`,
      `INSERT INTO \`__new_compaction_results\`(\`session_id\`, \`created_at\`, \`content\`) SELECT \`session_id\`, \`created_at\`, \`content\` FROM \`compaction_results\`;`,
      `DROP TABLE \`compaction_results\`;`,
      `ALTER TABLE \`__new_compaction_results\` RENAME TO \`compaction_results\`;`,
      `PRAGMA foreign_keys=ON;`,
    ],
  },
  {
    name: '20261106124453_enforcing_non_null',
    statements: [
      `ALTER TABLE \`message\` RENAME COLUMN \`message_index\` TO \`seq\`;`,
      `ALTER TABLE \`message\` ADD \`id\` text;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_api_keys\` (
\t\`provider\` text NOT NULL,
\t\`endpoint\` text NOT NULL,
\t\`key\` text PRIMARY KEY
);`,
      `INSERT INTO \`__new_api_keys\`(\`provider\`, \`endpoint\`, \`key\`) SELECT \`provider\`, \`endpoint\`, \`key\` FROM \`api_keys\`;`,
      `DROP TABLE \`api_keys\`;`,
      `ALTER TABLE \`__new_api_keys\` RENAME TO \`api_keys\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_message\` (
\t\`id\` text PRIMARY KEY,
\t\`session_id\` text NOT NULL,
\t\`content\` text NOT NULL,
\t\`role\` text NOT NULL,
\t\`seq\` integer NOT NULL,
\tCONSTRAINT \`fk_message_session_id_session_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`session_id\`) ON DELETE CASCADE
);`,
      `INSERT INTO \`__new_message\`(\`seq\`, \`session_id\`, \`content\`, \`role\`) SELECT \`seq\`, \`session_id\`, \`content\`, \`role\` FROM \`message\`;`,
      `DROP TABLE \`message\`;`,
      `ALTER TABLE \`__new_message\` RENAME TO \`message\`;`,
      `PRAGMA foreign_keys=ON;`,
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer DEFAULT 1793969071049 NOT NULL,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0 NOT NULL,
\t\`tokens_in_context_window\` integer DEFAULT 0 NOT NULL,
\t\`project_directory\` text NOT NULL
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `PRAGMA foreign_keys=ON;`,
      `DROP TABLE \`compaction_results\`;`,
    ],
  },
  {
    name: '20261114091534_correcting_default_timestamp',
    statements: [
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer NOT NULL,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0 NOT NULL,
\t\`tokens_in_context_window\` integer DEFAULT 0 NOT NULL,
\t\`project_directory\` text NOT NULL
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `PRAGMA foreign_keys=ON;`,
    ],
  },
  {
    name: '20261115013904_add_api_key_type',
    statements: [`ALTER TABLE \`api_keys\` ADD \`type\` text DEFAULT 'model' NOT NULL;`],
  },
  {
    name: '20261116093000_session_model_settings',
    statements: [
      `ALTER TABLE \`session\` ADD \`provider\` text;`,
      `ALTER TABLE \`session\` ADD \`model\` text;`,
      `ALTER TABLE \`session\` ADD \`reasoning_effort\` text;`,
    ],
  },
  {
    name: '20261127161030_session_names',
    statements: [
      `ALTER TABLE \`session\` ADD \`name\` text DEFAULT 'untitled' NOT NULL;`,
      // Every row added by the statement above carries the same placeholder,
      // so they are numbered per project directory before the unique index
      // exists. The order is (created_at, session_id) because session_id is
      // the only tie-breaker that is guaranteed to be unique.
      `UPDATE \`session\` SET \`name\` = 'untitled-' || (
  SELECT COUNT(*) FROM \`session\` AS \`other\`
  WHERE \`other\`.\`project_directory\` = \`session\`.\`project_directory\`
    AND (\`other\`.\`created_at\` < \`session\`.\`created_at\`
      OR (\`other\`.\`created_at\` = \`session\`.\`created_at\` AND \`other\`.\`session_id\` <= \`session\`.\`session_id\`))
);`,
      `CREATE UNIQUE INDEX \`session_project_directory_name_unique\` ON \`session\` (\`project_directory\`,\`name\`);`,
    ],
  },
  {
    name: '20261129133300_session_last_active',
    statements: [
      // Nullable rather than NOT NULL DEFAULT 0: SQLite cannot add a NOT NULL
      // column without a constant default, and a constant would be a lie. The
      // backfill gives every existing row its creation time, and
      // `createSession` writes the real value from here on.
      `ALTER TABLE \`session\` ADD \`last_active_at\` integer;`,
      `UPDATE \`session\` SET \`last_active_at\` = \`created_at\` WHERE \`last_active_at\` IS NULL;`,
    ],
  },
  {
    name: '20261201090000_session_mcp_servers',
    statements: [
      // JSON array of {name, scope}: the MCP servers this session has
      // connected. Nullable, so sessions created before the column existed
      // simply have no stored connections.
      `ALTER TABLE \`session\` ADD \`mcp_servers\` text;`,
    ],
  },
  {
    name: '20261219000000_image_data_urls_to_blobs',
    // Not pure SQL: each image part must be decoded, stored as a blob, and
    // rewritten in the row's content JSON. The transform lives in
    // ./imageMigration and is invoked via `run` below.
    statements: [],
    run: migrateImageDataUrlsToBlobs,
  },
  {
    name: '20261222011317_cascade_for_child_sessions_if_parent_deletes',
    statements: [
      `PRAGMA foreign_keys=OFF;`,
      `CREATE TABLE \`__new_session\` (
\t\`session_id\` text PRIMARY KEY,
\t\`created_at\` integer NOT NULL,
\t\`parent_session_id\` text,
\t\`messages_count\` integer DEFAULT 0 NOT NULL,
\t\`tokens_in_context_window\` integer DEFAULT 0 NOT NULL,
\t\`project_directory\` text NOT NULL,
\t\`last_active_at\` integer,
\t\`name\` text DEFAULT 'untitled' NOT NULL,
\t\`provider\` text,
\t\`model\` text,
\t\`reasoning_effort\` text,
\t\`mcp_servers\` text,
\tCONSTRAINT \`fk_session_parent_session_id_session_session_id_fk\` FOREIGN KEY (\`parent_session_id\`) REFERENCES \`session\`(\`session_id\`) ON DELETE CASCADE
);`,
      `INSERT INTO \`__new_session\`(\`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`, \`last_active_at\`, \`name\`, \`provider\`, \`model\`, \`reasoning_effort\`, \`mcp_servers\`) SELECT \`session_id\`, \`created_at\`, \`parent_session_id\`, \`messages_count\`, \`tokens_in_context_window\`, \`project_directory\`, \`last_active_at\`, \`name\`, \`provider\`, \`model\`, \`reasoning_effort\`, \`mcp_servers\` FROM \`session\`;`,
      `DROP TABLE \`session\`;`,
      `ALTER TABLE \`__new_session\` RENAME TO \`session\`;`,
      `CREATE UNIQUE INDEX \`session_project_directory_name_unique\` ON \`session\` (\`project_directory\`, \`name\`);`,
      `PRAGMA foreign_keys=ON;`,
    ],
  },
  {
    name: '20261227000000_subagent_session_purpose',
    statements: [
      // Subagent names are unique per parent, not per project directory, so
      // legacy duplicate (parent_session_id, name) pairs are renamed first
      // (each duplicate gets '-<rowid>' appended, which is unique) before the
      // partial unique index is created. Rows without a parent (main
      // sessions) are untouched.
      `UPDATE \`session\` SET \`name\` = \`name\` || '-' || \`rowid\`
WHERE \`rowid\` IN (
  SELECT \`rowid\` FROM (
    SELECT \`rowid\`,
      ROW_NUMBER() OVER (
        PARTITION BY \`parent_session_id\`, \`name\`
        ORDER BY \`created_at\`, \`session_id\`
      ) AS \`rn\`
    FROM \`session\`
    WHERE \`parent_session_id\` IS NOT NULL
  )
  WHERE \`rn\` > 1
);`,
      `ALTER TABLE \`session\` ADD \`purpose\` text;`,
      `CREATE UNIQUE INDEX \`session_parent_name_unique\` ON \`session\` (\`parent_session_id\`, \`name\`) WHERE \`parent_session_id\` IS NOT NULL;`,
    ],
  },
  {
    name: '20261228000000_session_project_directory_name_unique_parents_only',
    statements: [
      // Loosen the (project_directory, name) unique index to mains only:
      // subagent children keep per-parent uniqueness via
      // session_parent_name_unique and may share a name with children of
      // other parents in the same project directory.
      `DROP INDEX IF EXISTS \`session_project_directory_name_unique\`;`,
      `CREATE UNIQUE INDEX \`session_project_directory_name_unique\` ON \`session\` (\`project_directory\`, \`name\`) WHERE \`parent_session_id\` IS NULL;`,
    ],
  },
  {
    // Not pure SQL: SQLite has no `ALTER TABLE ... DROP COLUMN IF EXISTS`,
    // and `is_async` exists only in the user's real DB (added out of band),
    // never in any artifact. The conditional callback drops it on the real
    // DB at next startup and is a no-op for fresh DBs.
    name: '20261229000000_drop_is_async_column',
    statements: [],
    run: dropIsAsyncColumn,
  },
];
