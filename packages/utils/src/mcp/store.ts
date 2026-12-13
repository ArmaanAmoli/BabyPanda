import fs from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { McpServerNameSchema, type McpScope, type McpServerConfig } from '@baby-panda/types';

/**
 * MCP server configuration store.
 *
 * Two scopes, two files, one merged view:
 *
 * - global: `~/.babypanda/mcp.json` — available in every project
 * - local:  `<cwd>/.babypanda/mcp.json` — this project only
 *
 * Both files use the standard `mcpServers` JSON shape, so a config written
 * here stays portable with other MCP clients. The effective configuration is
 * the merge of both scopes, with the local scope winning on a name conflict.
 */

export { McpServerNameSchema };
export type { McpScope, McpServerConfig };

/** One configured server, tagged with the scope its entry came from. */
export interface ConfiguredMcpServer {
  name: string;
  scope: McpScope;
  config: McpServerConfig;
}

export interface McpDirs {
  cwd: string;
  home: string;
}

/** Thrown when a config file exists but cannot be parsed as an MCP config. */
export class McpConfigCorruptError extends Error {
  readonly filePath: string;
  constructor(message: string, filePath: string) {
    super(`${message} (${filePath})`);
    this.name = 'McpConfigCorruptError';
    this.filePath = filePath;
  }
}

/** Thrown when adding a server whose name already exists in the target scope. */
export class McpServerExistsError extends Error {
  readonly server: string;
  readonly scope: McpScope;
  constructor(server: string, scope: McpScope) {
    super(`MCP server "${server}" already exists in the ${scope} scope (use --force to overwrite)`);
    this.name = 'McpServerExistsError';
    this.server = server;
    this.scope = scope;
  }
}

/** Thrown when removing a server that is not configured in the target scope(s). */
export class McpServerNotFoundError extends Error {
  readonly server: string;
  constructor(server: string, scope?: McpScope) {
    super(
      scope === undefined
        ? `MCP server "${server}" is not configured in any scope`
        : `MCP server "${server}" is not configured in the ${scope} scope`,
    );
    this.name = 'McpServerNotFoundError';
    this.server = server;
  }
}

// Stored (on-disk) entry shapes: the standard mcpServers format carries no
// discriminator, so presence of `command` vs `url` decides the transport.
const StoredStdioEntrySchema = z
  .object({
    command: z.string().min(1),
    args: z.array(z.string()).optional().default([]),
    env: z.record(z.string(), z.string()).optional().default({}),
  })
  .strict();

const StoredRemoteEntrySchema = z
  .object({
    // The standard format tags remote entries with a transport type; only
    // streamable HTTP is supported, so the tag is accepted and ignored.
    type: z.enum(['http', 'sse']).optional(),
    url: z.url(),
    headers: z.record(z.string(), z.string()).optional().default({}),
  })
  .strict();

const StoredConfigFileSchema = z
  .object({
    mcpServers: z.record(z.string(), z.unknown()),
  })
  .strict();

function defaultDirs(): McpDirs {
  return { cwd: process.cwd(), home: os.homedir() };
}

export function mcpConfigPaths(dirs: Partial<McpDirs> = {}): Record<McpScope, string> {
  const { cwd, home } = { ...defaultDirs(), ...dirs };
  return {
    global: path.join(home, '.babypanda', 'mcp.json'),
    local: path.join(cwd, '.babypanda', 'mcp.json'),
  };
}

function parseStoredEntry(name: string, entry: unknown, filePath: string): McpServerConfig {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new McpConfigCorruptError(`MCP server "${name}" is not an object`, filePath);
  }
  const record = entry as Record<string, unknown>;
  if (typeof record['command'] === 'string') {
    const parsed = StoredStdioEntrySchema.safeParse(record);
    if (!parsed.success) {
      throw new McpConfigCorruptError(
        `MCP server "${name}" has an invalid stdio entry: ${parsed.error.issues.map((issue) => issue.message).join(', ')}`,
        filePath,
      );
    }
    return {
      transport: 'stdio',
      command: parsed.data.command,
      args: parsed.data.args,
      env: parsed.data.env,
    };
  }
  if (typeof record['url'] === 'string') {
    const parsed = StoredRemoteEntrySchema.safeParse(record);
    if (!parsed.success) {
      throw new McpConfigCorruptError(
        `MCP server "${name}" has an invalid remote entry: ${parsed.error.issues.map((issue) => issue.message).join(', ')}`,
        filePath,
      );
    }
    return { transport: 'remote', url: parsed.data.url, headers: parsed.data.headers };
  }
  throw new McpConfigCorruptError(
    `MCP server "${name}" has neither a "command" (stdio) nor a "url" (remote)`,
    filePath,
  );
}

function storedEntry(config: McpServerConfig): Record<string, unknown> {
  if (config.transport === 'stdio') {
    return { command: config.command, args: config.args, env: config.env };
  }
  return {
    type: 'http',
    url: config.url,
    ...(Object.keys(config.headers).length > 0 ? { headers: config.headers } : {}),
  };
}

async function readScopeFile(filePath: string, scope: McpScope): Promise<ConfiguredMcpServer[]> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(filePath, 'utf-8');
  } catch {
    // A missing file is an empty scope, not an error.
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new McpConfigCorruptError('MCP config is not valid JSON', filePath);
  }
  const validated = StoredConfigFileSchema.safeParse(parsed);
  if (!validated.success) {
    throw new McpConfigCorruptError(
      `MCP config must be an object with a "mcpServers" record: ${validated.error.issues.map((issue) => issue.message).join(', ')}`,
      filePath,
    );
  }
  return Object.entries(validated.data.mcpServers).map(([name, entry]) => ({
    name,
    scope,
    config: parseStoredEntry(name, entry, filePath),
  }));
}

async function writeScopeFile(filePath: string, servers: ConfiguredMcpServer[]): Promise<void> {
  const mcpServers: Record<string, unknown> = {};
  for (const server of servers) {
    mcpServers[server.name] = storedEntry(server.config);
  }
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, `${JSON.stringify({ mcpServers }, null, 2)}\n`, 'utf-8');
}

/**
 * The effective configuration: global merged with local, local winning on a
 * name conflict. Sorted by name so listings are stable.
 */
export async function loadMcpServers(dirs: Partial<McpDirs> = {}): Promise<ConfiguredMcpServer[]> {
  const paths = mcpConfigPaths(dirs);
  const byScope = await Promise.all([
    readScopeFile(paths.global, 'global'),
    readScopeFile(paths.local, 'local'),
  ]);
  const byName = new Map<string, ConfiguredMcpServer>();
  for (const server of [...byScope[0], ...byScope[1]]) {
    byName.set(server.name, server); // local is applied last, so it wins
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** Resolves one server by name with local-scope precedence. */
export async function getMcpServer(
  name: string,
  dirs: Partial<McpDirs> = {},
): Promise<ConfiguredMcpServer | null> {
  const servers = await loadMcpServers(dirs);
  return servers.find((server) => server.name === name) ?? null;
}

export interface AddMcpServerInput {
  name: string;
  scope: McpScope;
  config: McpServerConfig;
  /** Overwrite an existing entry with the same name in the target scope. */
  force?: boolean;
}

/**
 * Adds (or with `force`, replaces) a server in one scope. Other entries in
 * that scope's file are preserved untouched.
 */
export async function addMcpServer(
  input: AddMcpServerInput,
  dirs: Partial<McpDirs> = {},
): Promise<void> {
  const name = McpServerNameSchema.parse(input.name);
  const paths = mcpConfigPaths(dirs);
  const filePath = paths[input.scope];
  const existing = await readScopeFile(filePath, input.scope);
  if (existing.some((server) => server.name === name) && input.force !== true) {
    throw new McpServerExistsError(name, input.scope);
  }
  const next = existing.filter((server) => server.name !== name);
  next.push({ name, scope: input.scope, config: input.config });
  await writeScopeFile(filePath, next);
}

/**
 * Removes a server. With a scope, only that scope is touched and a missing
 * name is an error; without a scope, the name is removed from every scope
 * that has it and the removed scopes are returned.
 */
export async function removeMcpServer(
  name: string,
  scope: McpScope | undefined,
  dirs: Partial<McpDirs> = {},
): Promise<McpScope[]> {
  const paths = mcpConfigPaths(dirs);
  const scopes: McpScope[] = scope === undefined ? ['global', 'local'] : [scope];
  const removed: McpScope[] = [];
  for (const current of scopes) {
    const filePath = paths[current];
    const existing = await readScopeFile(filePath, current);
    if (!existing.some((server) => server.name === name)) continue;
    await writeScopeFile(
      filePath,
      existing.filter((server) => server.name !== name),
    );
    removed.push(current);
  }
  if (removed.length === 0) {
    throw new McpServerNotFoundError(name, scope);
  }
  return removed;
}
