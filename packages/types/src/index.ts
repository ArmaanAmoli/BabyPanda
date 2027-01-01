import z from 'zod';
import { ToolError } from './error';

const BaseSchema = z.object({});

/**
 * Names of the tools the agent can execute.
 *
 * External MCP servers contribute their own tools under
 * `mcp__<server>__<tool>` names, so the set of valid names is open: any
 * string parses, and an unknown name is answered by the tool executor's
 * default case (an "Unknown tool" result) rather than a schema rejection.
 */
export const ToolNameSchema = z.string();
export type ToolName = z.infer<typeof ToolNameSchema>;
/** A persisted/displayed call may predate the known-tool list. */
export type ToolCallName = ToolName | 'unknown';

/**
 * Where an MCP server is configured: `global` (`~/.babypanda/mcp.json`,
 * every project) or `local` (`<cwd>/.babypanda/mcp.json`, this project).
 */
export const McpScopeSchema = z.enum(['global', 'local']);
export type McpScope = z.infer<typeof McpScopeSchema>;

/**
 * Server names become part of the model-facing tool name
 * (`mcp__<server>__<tool>`), so they are restricted to characters that are
 * safe inside a tool name.
 */
export const McpServerNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, 'letters, digits, hyphens and underscores only');

/** A stdio MCP server: a command the agent spawns. */
export const StdioServerConfigSchema = z.object({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});

/** A remote MCP server: a streamable-HTTP endpoint with static headers. */
export const RemoteServerConfigSchema = z.object({
  transport: z.literal('remote'),
  url: z.url(),
  headers: z.record(z.string(), z.string()),
});

export const McpServerConfigSchema = z.discriminatedUnion('transport', [
  StdioServerConfigSchema,
  RemoteServerConfigSchema,
]);

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

/**
 * One MCP server a session has connected, as persisted on the session row.
 * Restored (and re-connected) when the session is opened again.
 */
export const McpConnectionSchema = z.object({
  name: z.string().min(1),
  scope: McpScopeSchema,
});

export type McpConnection = z.infer<typeof McpConnectionSchema>;

/** Prefix of every model-facing tool name that belongs to an MCP server. */
export const MCP_TOOL_PREFIX = 'mcp__';

/** Builds the model-facing tool name for one tool of one MCP server. */
export function mcpToolName(server: string, tool: string): string {
  return `${MCP_TOOL_PREFIX}${server}__${tool}`;
}

/**
 * Splits a model-facing tool name back into its server and tool parts.
 * Returns null when the name is not an MCP tool name.
 */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  if (!name.startsWith(MCP_TOOL_PREFIX)) return null;
  const rest = name.slice(MCP_TOOL_PREFIX.length);
  const separator = rest.indexOf('__');
  if (separator <= 0 || separator === rest.length - 2) return null;
  return { server: rest.slice(0, separator), tool: rest.slice(separator + 2) };
}

export enum OpenAiRoles {
  system = 'system',
  user = 'user',
  assistant = 'assistant',
  tool = 'tool',
}

export enum Role {
  system = 'system',
  user = 'user',
  assistant = 'assistant',
  tool = 'tool',
  compaction = 'compaction',
  // User-invoked skill injection. Stored in the DB like any other row, but the
  // provider only ever sees it as a `user` message (see cleanMessage).
  skill = 'skill',
}

export enum ReasoningEffort {
  none = 'none',
  minimal = 'minimal',
  low = 'low',
  medium = 'medium',
  high = 'high',
  xhigh = 'xhigh',
  max = 'max',
}

export const ToolCallSchema = z.object({
  id: z.string(),
  type: z.literal('function'),
  function: z.object({
    name: z.string(),
    arguments: z.string(),
  }),
});

export type ToolCall = z.infer<typeof ToolCallSchema>;

export const ImageUrlSchema = z.string();

export const TextContentPartSchema = BaseSchema.extend({
  type: z.literal('text'),
  text: z.string(),
});

export const ImageContentPartSchema = BaseSchema.extend({
  type: z.literal('image'),
  /** Inline data URL for an active image. Optional: a persisted part may
   * reference a blob by sha256 hash (`hash`) instead, resolved lazily from
   * the blob store. */
  image: ImageUrlSchema.optional(),
  /** sha256 of the image bytes stored in the blob store (`~/.babypanda/.local/blob-store/<sha256>`).
   * Optional: when set, `image` may be absent and resolved via `blobToDataUrl`. */
  hash: z.string().optional(),
});

/**
 * OpenAI-style content parts for a user message: text parts plus image parts.
 * An image part carries either an inline data URL (`image`) or a blob-store
 * reference (`hash`). An array rather than a fixed [text, image] tuple so one
 * prompt can carry several pasted images.
 */
export const MultiModalContentSchema = z.array(
  z.union([TextContentPartSchema, ImageContentPartSchema]),
);

export type MultiModalContent = z.infer<typeof MultiModalContentSchema>;
export type ImageContentPart = z.infer<typeof ImageContentPartSchema>;

export const UserMessageSchema = z.object({
  role: z.literal(Role.user),
  content: z.string().or(MultiModalContentSchema),
  /**
   * True when the message carries output produced by a tool (today: the
   * image attached by `view_image`) rather than something the user typed.
   * `.default(false)` inside `.optional()` keeps the property optional for
   * literals (no need to repeat `false` everywhere) while rows written before
   * the flag existed still parse to `false`, so the CLI can render real user
   * messages only.
   */
  isInjected: z.boolean().default(false).optional(),
});

export type UserMessage = z.infer<typeof UserMessageSchema>;

export const SystemMessageSchema = z.object({
  role: z.literal(Role.system),
  content: z.string(),
});

export type SystemMessage = z.infer<typeof SystemMessageSchema>;

export const AssistantMessageSchema = z.object({
  role: z.literal(Role.assistant),
  content: z.string(),
  reasoning_content: z.string(),
  tool_calls: z.array(ToolCallSchema),
});

export type AssistantMessage = z.infer<typeof AssistantMessageSchema>;

export const ToolMessageSchema = z.object({
  role: z.literal(Role.tool),
  content: z.string(),
  tool_call_id: z.string(),
});

export type ToolMessage = z.infer<typeof ToolMessageSchema>;

export const CompactionMessageSchema = z.object({
  role: z.literal(Role.compaction),
  content: z.string(),
});
export type CompactionMessage = z.infer<typeof CompactionMessageSchema>;

/**
 * A skill activated by the user via `/<skill-name>` in the CLI. The DB row has
 * `role: 'skill'` and its content is the JSON of the inner provider-facing
 * message plus the skill name (used by the CLI to render the loaded notice).
 */
export const SkillMessageSchema = z.object({
  role: z.literal(Role.user),
  name: z.string(),
  content: z.string(),
});
export type SkillMessage = z.infer<typeof SkillMessageSchema>;

/** History entry as the CLI sees it: the outer DB row role wins. */
export const SkillHistoryEntrySchema = z.object({
  role: z.literal(Role.skill),
  name: z.string(),
  content: z.string(),
});
export type SkillHistoryEntry = z.infer<typeof SkillHistoryEntrySchema>;

/** Server -> CLI notification about a skill activation attempt. */
export const SkillEventPayloadSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
});
export type SkillEventPayload = z.infer<typeof SkillEventPayloadSchema>;

/** Server -> CLI notification that context compaction started or finished. */
export const CompactionEventPayloadSchema = z.object({
  compacting: z.boolean(),
});
export type CompactionEventPayload = z.infer<typeof CompactionEventPayloadSchema>;

export type MessagesArray = (AssistantMessage | UserMessage | ToolMessage | SystemMessage)[];

export type DBMessage = {
  id: string;
  sessionId: string;
  content: string;
  role: Role;
  sequence: number;
};

export enum ContentType {
  content = 'content',
  reasoning_content = 'reasoning_content',
  tool_call = 'tool_call',
  tool_result = 'tool_result',
  unidentified = 'unidentified',
  permission = 'permission',
  /**
   * Dedicated error stream: server -> CLI chunks of this type render as a
   * separate, red message in the transcript instead of merging into the
   * assistant's prose.
   */
  error = 'error',
}

export enum LogType {
  agent = 'agent.log',
  db = 'db.log',
  server = 'server.log',
  cli = 'cli.log',
}

export const ServerStreamChunkSchema = z.object({
  role: z.enum(ContentType),
  content: z.string(),
});

export type ServerStreamChunkSchemaType = z.infer<typeof ServerStreamChunkSchema>;

export const UserPermissionSchema = z.object({
  toolCallId: z.string(),
  permission: z.boolean().default(false),
  content: z.string(),
});

export type UserPermission = z.infer<typeof UserPermissionSchema>;

export const WsEventTypeSchema = z.enum([
  'permission',
  'message',
  'setting',
  'tool',
  'tool_result',
  'skill',
  'compaction',
  'subagent',
  'mcp',
  'background',
  'reasoning_end',
  'token_usage',
]);

export const WsEventTypes = WsEventTypeSchema.enum;

/**
 * Server -> CLI notification that the agent issued one batch of tool calls
 * (a single assistant message). `arguments` is the parsed argument object,
 * not the raw JSON string the provider sent.
 */
export const WsToolCallRequestSchema = z.object({
  id: z.string(),
  name: ToolNameSchema,
  arguments: z.record(z.string(), z.unknown()),
});
export type WsToolCallRequest = z.infer<typeof WsToolCallRequestSchema>;

export const WsToolCallStatsSchema = z.object({
  lines: z.number().int().nonnegative().optional(),
  added: z.number().int().nonnegative().optional(),
  removed: z.number().int().nonnegative().optional(),
  matches: z.number().int().nonnegative().optional(),
  results: z.number().int().nonnegative().optional(),
});
export type WsToolCallStats = z.infer<typeof WsToolCallStatsSchema>;

export const WsToolPageResultSchema = z.object({
  url: z.string(),
  success: z.boolean(),
  error: z.string().optional(),
});
export type WsToolPageResult = z.infer<typeof WsToolPageResultSchema>;

/**
 * Server -> CLI notification that a single tool call finished. `before` is
 * only present for write/edit: the file content immediately before that
 * mutation (null = the file did not exist). `pages` is only present for
 * get_web_page and carries one outcome per requested URL.
 */
export const WsToolResultEventSchema = z.object({
  id: z.string(),
  name: ToolNameSchema,
  success: z.boolean(),
  error: z.string().optional(),
  before: z.string().nullish(),
  stats: WsToolCallStatsSchema.optional(),
  pages: z.array(WsToolPageResultSchema).optional(),
});
export type WsToolResultEvent = z.infer<typeof WsToolResultEventSchema>;

/**
 * Persisted shape of a tool DB row's JSON content: the raw result plus the
 * outcome metadata the CLI needs to render history (status, before-snapshot,
 * stats). `content` stays a string so ToolMessageSchema remains valid.
 */
export const ToolResultRecordSchema = z.object({
  role: z.literal(Role.tool),
  tool_call_id: z.string(),
  content: z.string(),
  success: z.boolean().optional(),
  error: z.string().optional(),
  before: z.string().nullish(),
  stats: WsToolCallStatsSchema.optional(),
  pages: z.array(WsToolPageResultSchema).optional(),
});
export type ToolResultRecord = z.infer<typeof ToolResultRecordSchema>;

export const PermissionsEnumsSchema = z.enum(['allowOnce', 'allowAlways']);
export const PermissionsEnums = PermissionsEnumsSchema.enum;

export const WsEventMessageSchema = z.discriminatedUnion('eventType', [
  z.discriminatedUnion('permission', [
    BaseSchema.extend({
      eventType: z.literal(WsEventTypeSchema.enum.permission),
      permission: z.enum(PermissionsEnums).exclude([PermissionsEnums.allowAlways]),
      permissionGranted: z.boolean(),
      toolCallId: z.string(),
    }),
    BaseSchema.extend({
      eventType: z.literal(WsEventTypeSchema.enum.permission),
      permission: z.literal(PermissionsEnums.allowAlways),
    }),
  ]),
  z.discriminatedUnion('role', [
    BaseSchema.extend({
      eventType: z.literal(WsEventTypeSchema.enum.message),
      // skill content only travels via the dedicated `skill` event
      role: z.enum(Role).exclude([Role.assistant, Role.skill]),
      content: z.string().or(MultiModalContentSchema),
    }),
    // BaseSchema.extend({
    //   eventType: z.literal(WsEventTypeSchema.enum.message),
    //   role: z.literal(Role.assistant),
    //   contentType: z.enum(ContentType),
    //   content: z.string(),
    // }),
  ]),
  BaseSchema.extend({
    eventType: z.literal(WsEventTypeSchema.enum.setting),
    setting: z.object({
      provider: z.string().optional(),
      model: z.string().optional(),
      reasoningEffort: z.enum(ReasoningEffort).optional(),
      apiKey: z.string().optional(),
      bypassPermissions: z.boolean().optional(),
    }),
  }),
  BaseSchema.extend({
    eventType: z.literal(WsEventTypeSchema.enum.skill),
    name: z.string().min(1),
    args: z.string().optional(),
  }),
  // CLI -> server MCP actions. `connect`/`disconnect` need only `name`;
  // `add` also carries the scope, the parsed server config and `force`;
  // `remove` carries the optional scope (absent = every scope).
  BaseSchema.extend({
    eventType: z.literal(WsEventTypeSchema.enum.mcp),
    action: z.enum(['connect', 'disconnect', 'add', 'remove']),
    name: z.string().min(1),
    scope: McpScopeSchema.optional(),
    config: McpServerConfigSchema.optional(),
    force: z.boolean().optional(),
  }),
  BaseSchema.extend({
    eventType: z.literal(WsEventTypeSchema.enum.background),
    action: z.enum(['list', 'kill', 'killAll']),
    processId: z.string().optional(),
  }),
  // Server -> CLI: a reasoning segment finished. Emitted before the first
  // content or tool-call delta that follows it, or in finalizeStream if
  // neither comes. `durationMs` is the time from the first reasoning delta
  // to that boundary.
  BaseSchema.extend({
    eventType: z.literal(WsEventTypeSchema.enum.reasoning_end),
    durationMs: z.number().int().nonnegative(),
  }),
  // Server -> CLI: token usage update for the current turn. Emitted at most
  // ~4 times per second during streaming and once at the end of each
  // request. `outputTokens` is the turn total so far (finished requests +
  // current estimate). Compaction and subagent tokens are excluded.
  BaseSchema.extend({
    eventType: z.literal(WsEventTypeSchema.enum.token_usage),
    outputTokens: z.number().int().nonnegative(),
  }),
]);

/**
 * Server -> CLI MCP status push: the full state of every configured server,
 * so the `/mcp` menu can render without a second round trip.
 */
/** One tool a connected MCP server advertises, for the /mcp detail view. */
export const McpServerToolSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
});

export const McpServerStatusSchema = z.object({
  name: z.string(),
  scope: McpScopeSchema,
  status: z.enum(['connected', 'disconnected', 'failed', 'not-configured']),
  /** Absent for a persisted server that is no longer configured. */
  transport: z.enum(['stdio', 'remote']).optional(),
  /** Present for a connected server: how many tools it advertises. */
  toolCount: z.number().int().nonnegative().optional(),
  /** Present for a connected server: the discovered tools. */
  tools: z.array(McpServerToolSchema).optional(),
  /** Present for a failed server: why the connection failed. */
  error: z.string().optional(),
});

export type McpServerStatus = z.infer<typeof McpServerStatusSchema>;

export const McpStatusPayloadSchema = z.object({
  servers: z.array(McpServerStatusSchema),
});

export type McpStatusPayload = z.infer<typeof McpStatusPayloadSchema>;

export type WsEventMessage = z.infer<typeof WsEventMessageSchema>;

export const WsCommonMessageSchema = z.object({
  eventType: z.enum(WsEventTypes),
  payload: z.unknown(),
});

export type WsCommonMessage = z.infer<typeof WsCommonMessageSchema>;

/** Strips control characters so a rendered name can never break a row. */
// Build the control-characters character class dynamically to avoid
// embedding literal control characters in the source (eslint no-control-regex).
const controlChars = Array.from({length: 32}, (_, i) => String.fromCharCode(i)).join('')
  + Array.from({length: 32}, (_, i) => String.fromCharCode(127 + i)).join('');
const stripControlChars = (value: string): string =>
  value.replace(new RegExp(`[${controlChars}]`, 'gu'), '');

export const BackgroundProcessSchema = z.object({
  processId: z.string(),
  pid: z.number(),
  command: z.string(),
  logFilePath: z.string(),
  /**
   * Short human-readable name the model gave a background process, for
   * example "dev-server" or "build". Absent for unnamed processes and for
   * rows written before the field existed, so the payload stays
   * backward-compatible.
   */
  name: z.string().max(40).transform(stripControlChars).optional(),
});

export type BackgroundProcess = z.infer<typeof BackgroundProcessSchema>;

export const BackgroundProcessListPayloadSchema = z.object({
  processes: z.array(BackgroundProcessSchema),
});

export type BackgroundProcessListPayload = z.infer<typeof BackgroundProcessListPayloadSchema>;

export const ShellCallSchema = z.object({
  command: z.string().min(1),
  timeout: z.number().int().positive().max(600_000).default(120000).optional(),
  isAsync: z.boolean().default(false),
  /**
   * The process id of a background shell that is already running. Leave it
   * out to start a new command; set it to write the command to that
   * process's stdin instead of starting a new one, in which case `isAsync`
   * is ignored.
   *
   * Named `processId` to match `kill_shell`: a generic name like `id` reads
   * as the id of the command being started, and a model then fills it in
   * with a made-up value instead of leaving it out.
   */
  processId: z.string().min(1).optional(),
  /**
   * Short human-readable name for a background process, shown in the
   * `/background-process` list so the user can tell processes apart (for
   * example "dev-server", "build", "test-runner"). Only background spawns
   * (`isAsync: true`) use it; a name on any other shell call is ignored.
   */
  name: z
    .string()
    .max(40, 'Name must be at most 40 characters')
    .transform(stripControlChars)
    .optional(),
});

/**
 * Arguments of the `kill_shell` tool: the process id of a background shell
 * command, exactly as the shell call returned it.
 */
export const KillShellCallSchema = z.object({
  processId: z.string().min(1).describe('The process id returned by the asynchronous shell call.'),
});

export const ReadToolSchema = z.object({
  path: z.string().describe('Location of file'),
  offset: z.number().optional().describe('Starting line number'),
  limit: z.number().optional().describe('Number of lines coming after offset (including offset)'),
});

/**
 * Default cap on matching lines returned by the `grep` tool. Mirrors
 * opencode's `FileSystem.DEFAULT_SEARCH_LIMIT`; the tool description quotes it.
 */
export const DEFAULT_SEARCH_LIMIT = 100;

/**
 * Arguments for the ripgrep-backed `grep` tool. Field-for-field the same
 * surface as opencode's grep (pattern/path/include/literal/caseSensitive/limit),
 * expressed in zod rather than Effect Schema.
 */
export const GrepToolSchema = z.object({
  pattern: z
    .string()
    .min(1, 'Pattern must not be empty')
    .describe('Regular expression or literal text to match in file contents.'),
  path: z
    .string()
    .describe('File or directory to search. Defaults to the current working directory.')
    .optional(),
  include: z
    .string()
    .describe('Glob pattern to filter files (for example, "*.js" or "*.{ts,tsx}")')
    .optional(),
  literal: z
    .boolean()
    .default(false)
    .describe('Treat `pattern` as exact text instead of a regular expression (default: false).'),
  caseSensitive: z.boolean().default(true).describe('Use case-sensitive matching (default: true).'),
  limit: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_SEARCH_LIMIT)
    .describe(`Maximum number of matching lines to return (default: ${DEFAULT_SEARCH_LIMIT})`),
});
/**
 * Arguments as the model supplies them: everything except `pattern` is
 * optional; the tool applies the defaults (`literal=false`,
 * `caseSensitive=true`, `limit=DEFAULT_SEARCH_LIMIT`) itself.
 */
export type GrepToolInput = z.input<typeof GrepToolSchema>;

export const EditToolSchema = z.object({
  path: z.string().describe('Location of file'),
  old_str: z.string().describe('String that will be replaced'),
  new_str: z.string().describe('The string that will replace'),
});

export const GlobToolSchema = z.object({
  pattern: z.string().describe('String that will be replaced'),
  ignorePatterns: z.array(z.string()).describe('The string that will replace').optional(),
});

export const DeleteToolSchema = z.object({
  path: z.string().describe('path of the file'),
  options: z
    .object({
      force: z.boolean().optional().default(false),
      maxRetries: z.number().optional().default(0),
      recursive: z.boolean().optional().default(false),
      retryDelay: z.number().default(100),
    })
    .optional(),
});

export const ListToolSchema = z.object({
  path: z.string(),
});

export const WriteToolSchema = z.object({
  path: z.string(),
  content: z.string(),
});

export const MkdirSchema = z.object({
  path: z.string(),
});

export const WebSearchSchema = z.object({
  query: z.string(),
});

export const GetWebPageSchema = z.object({
  url: z.array(z.string()),
});

const subAgentPurposes = ['Explore', 'Plan', 'General'] as const;
export const SubAgentPurposeSchema = z.enum(subAgentPurposes);
export type SubAgentPurpose = z.infer<typeof SubAgentPurposeSchema>;

export const SubAgentSchema = z.object({
  /**
   * Short human-readable label for the run, chosen by the model. Shown in
   * the prompt box view selector and the subagent view header.
   */
  name: z.string().trim().min(1).max(48),
  prompt: z.string(),
  purpose: SubAgentPurposeSchema,
  /**
   * The model the subagent runs on. Must be one of the configured sub-agent
   * models; each accepts its own reasoning efforts.
   */
  model: z.string(),
  /**
   * Reasoning effort for the subagent run. The tool definition restricts the
   * accepted values to the efforts the subagent model accepts; this schema
   * only validates that the value is a real effort.
   */
  reasoningEffort: z.enum(ReasoningEffort),
});
export type SubAgent = z.infer<typeof SubAgentSchema>;

/**
 * The complete result collected from a subagent run. Content and reasoning
 * contain every streamed chunk in order; tool calls and results preserve the
 * work the subagent performed before it produced its final answer.
 */
export const SubAgentResultSchema = z.object({
  name: z.string(),
  purpose: SubAgentPurposeSchema,
  prompt: z.string(),
  model: z.string(),
  reasoningEffort: z.enum(ReasoningEffort),
  content: z.string(),
  reasoning: z.string(),
  toolCalls: z.array(WsToolCallRequestSchema),
  toolResults: z.array(WsToolResultEventSchema),
  errors: z.array(z.string()),
  completed: z.boolean(),
  success: z.boolean(),
});
export type SubAgentResult = z.infer<typeof SubAgentResultSchema>;

/**
 * Lifecycle and streaming events for a running subagent, emitted by the
 * parent agent as the `subagent` WebSocket event so the CLI can render the
 * subagent's transcript live. `start` opens the stream, `end` closes it;
 * between them the subagent's content, reasoning, tool calls and tool
 * results flow through unchanged.
 *
 * `callId` is the id of the `sub_agent` tool call in the parent session, so
 * the CLI can correlate this stream with the bullet in the parent transcript.
 */
export const SubAgentEventSchema = z.object({
  /** Id of the `sub_agent` tool call in the parent session; keys the transcript in the CLI. */
  callId: z.string().min(1),
  name: z.string().min(1),
  purpose: SubAgentPurposeSchema,
  event: z.enum([
    'start',
    'content',
    'reasoning_content',
    'reasoning_end',
    'token_usage',
    'tool_call',
    'tool_result',
    'error',
    'end',
  ]),
  /** `start` only: the full instructions the subagent was given. */
  prompt: z.string().optional(),
  /** `start` only: the model the subagent runs on. */
  model: z.string().optional(),
  /** `start` only: the reasoning effort for the subagent run. */
  reasoningEffort: z.enum(ReasoningEffort).optional(),
  /** `content`, `reasoning_content` and `error` payloads. */
  content: z.string().optional(),
  /** `reasoning_end` only. */
  durationMs: z.number().int().nonnegative().optional(),
  /** `token_usage` only. */
  outputTokens: z.number().int().nonnegative().optional(),
  /** `tool_call` only. */
  toolCalls: z.array(WsToolCallRequestSchema).optional(),
  /** `tool_result` only. */
  toolResult: WsToolResultEventSchema.optional(),
  /** `error` and `end` only: what went wrong, when anything did. */
  error: z.string().optional(),
  /** `end` only: whether the subagent completed successfully. */
  success: z.boolean().optional(),
});
export type SubAgentEvent = z.infer<typeof SubAgentEventSchema>;

/**
 * Arguments for the `view_image` tool: read an image file off disk so the
 * model can see it. Handled natively by the tool executor; the tool result
 * carries only a status line, while the image itself is sent as a user message.
 */
export const ViewImageCallSchema = z.object({
  path: z.string().min(1),
});

export const ToolContentFrontEndSchema = z.object({ name: ToolNameSchema, argument: z.unknown() });

/**
 * What a row in `api_keys` is for. `model` rows are LLM provider credentials
 * (the key doubles as the primary key of the table); `web` rows are
 * credentials for web-facing tools such as Exa. Splitting them by type keeps
 * "which providers can I chat with" and "which web tools are configured"
 * separable as more of each are added.
 */
export type ApiKeyType = 'model' | 'web';

export const API_KEY_TYPES: ApiKeyType[] = ['model', 'web'];

/** Provider name used for Exa credentials in the `api_keys` table. */
export const EXA_PROVIDER = 'exa';

/** Endpoint stored alongside an Exa key; matches the exa-js default. */
export const EXA_ENDPOINT = 'https://api.exa.ai';

export const ReadSkillSchema = z.object({
  name: z.string(),
});

export const AddSkillSchema = z.object({
  // Must match the folder-name regex used by skill discovery
  // (skillFoldersNameRegex in @baby-panda/utils), otherwise the created
  // folder is skipped and the skill stays invisible.
  name: z
    .string()
    .nonempty()
    .regex(
      /^[a-z]+(-+[a-z0-9]+)*$/,
      'lowercase letters and single hyphens only, e.g. "code-review"',
    ),
  description: z.string().nonempty(),
  content: z.string().nonempty(),
  isGlobal: z.boolean().default(false),
  disableModelInvocation: z.boolean().default(false),
});
export type AddSkill = z.infer<typeof AddSkillSchema>;
export { ToolError };
