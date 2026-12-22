import { type ColumnBaseConfig, type ColumnType, type TableConfig } from 'drizzle-orm';
import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteColumn,
  type SQLiteTableWithColumns,
} from 'drizzle-orm/sqlite-core';
import { Role, ReasoningEffort, type ApiKeyType } from '@baby-panda/types';

// `parent_session_id` references `session_id` on the same table
// (self-referential foreign key with ON DELETE CASCADE).
// Because `Session` references itself inside its own initializer, TypeScript
// cannot infer its type (circular reference). We annotate it explicitly with
// precise column types so `db.select().from(Session)` etc. keep their
// inferred value types downstream (methods.ts, agent.ts).
type SessionColumn<TData, TNotNull extends boolean = false, THasDefault extends boolean = false> = SQLiteColumn<
  ColumnBaseConfig<ColumnType> & {
    notNull: TNotNull;
    hasDefault: THasDefault;
    data: TData;
    generated: undefined;
    identity: undefined;
  }
>;
export const Session: SQLiteTableWithColumns<
  TableConfig<
    {
      id: SessionColumn<string, true, false>;
      createdAt: SessionColumn<number, true, true>;
      parentSessionId: SessionColumn<string | null>;
      messagesCount: SessionColumn<number, true, true>;
      tokensInContextWindow: SessionColumn<number, true, true>;
      projectDirectory: SessionColumn<string, true, false>;
      lastActiveAt: SessionColumn<number | null>;
      name: SessionColumn<string, true, true>;
      provider: SessionColumn<string | null>;
      model: SessionColumn<string | null>;
      reasoningEffort: SessionColumn<ReasoningEffort | null>;
      mcpServers: SessionColumn<string | null>;
    }
  >
> = sqliteTable(
  'session',
  {
    id: text('session_id').primaryKey(),
    createdAt: integer('created_at')
      .$defaultFn(() => Date.now())
      .notNull(),
    parentSessionId: text('parent_session_id')
      .references(() => Session.id, { onDelete: 'cascade' }),
    messagesCount: integer('messages_count').default(0).notNull(),
    tokensInContextWindow: integer('tokens_in_context_window').default(0).notNull(),
    projectDirectory: text('project_directory').notNull(),
    // When the session was last used: opened, or received a message. Nullable
    // because the column is added to an existing table; the migration
    // backfills every row with its `createdAt`, and `createSession` writes it
    // from the start, so a null only survives on a row an older process
    // inserted after the backfill ran.
    lastActiveAt: integer('last_active_at'),
    // Human-facing label, shown in the status bar and `babypanda list`.
    // `createSession` always writes `untitled-<n>`; the default only exists
    // so the column can be added to an existing table.
    name: text('name').notNull().default('untitled'),
    // Last used model settings for this session. Nullable because sessions
    // created before these columns existed have no stored choice; the agent
    // then falls back to its defaults.
    provider: text('provider'),
    model: text('model'),
    reasoningEffort: text('reasoning_effort').$type<ReasoningEffort>(),
    // MCP servers this session has connected, as a JSON array of
    // {name, scope}. Nullable because sessions created before the column
    // existed have no stored connections; the agent then starts with none.
    // Stored as JSON text and parsed by the agent, like message content.
    mcpServers: text('mcp_servers'),
  },
  (table) => [
    // A label only has to be unique inside one folder: two projects may both
    // call a session "untitled-1" without colliding.
    uniqueIndex('session_project_directory_name_unique').on(table.projectDirectory, table.name),
  ],
);

export const Message = sqliteTable('message', {
  id: text('id').primaryKey(),
  sessionId: text('session_id')
    .references(() => Session.id, { onDelete: 'cascade' })
    .notNull(),
  content: text('content').notNull(),
  role: text('role').$type<Role>().notNull(),
  sequence: integer('seq').notNull(),
});

export const ApiKeys = sqliteTable('api_keys', {
  provider: text('provider').notNull(),
  endpoint: text('endpoint').notNull(),
  key: text('key').primaryKey().notNull(),
  // Rows written before this column existed are model providers, so the
  // default keeps them queryable as such.
  type: text('type').$type<ApiKeyType>().notNull().default('model'),
});

// export const CompactionResults = sqliteTable(
//   'compaction_results',
//   {
//     sessionId: text('session_id').references(() => Session.id, { onDelete: 'cascade' }),
//     createdAt: integer('created_at'),
//     content: text('content'),
//   },
//   (table) => [primaryKey({ columns: [table.sessionId, table.createdAt] })],
// );
