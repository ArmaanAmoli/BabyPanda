import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import {
  loadMcpServers,
  getMcpServer,
  addMcpServer,
  removeMcpServer,
  mcpConfigPaths,
  McpConfigCorruptError,
  McpServerExistsError,
  McpServerNotFoundError,
  type McpDirs,
} from '../mcp/store';

let home: string;
let cwd: string;
let dirs: McpDirs;

const stdioConfig = {
  transport: 'stdio' as const,
  command: 'npx',
  args: ['-y', '@playwright/mcp@latest', '--headless'],
  env: { DEBUG: 'pw:mcp*' },
};

const remoteConfig = {
  transport: 'remote' as const,
  url: 'https://example.com/mcp',
  headers: { Authorization: 'Bearer token' },
};

function writeConfig(scope: 'global' | 'local', content: unknown) {
  const filePath = mcpConfigPaths(dirs)[scope];
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

function readRawConfig(scope: 'global' | 'local'): string {
  return readFileSync(mcpConfigPaths(dirs)[scope], 'utf-8');
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'bp-home-'));
  cwd = mkdtempSync(path.join(tmpdir(), 'bp-cwd-'));
  dirs = { cwd, home };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

describe('loadMcpServers', () => {
  test('returns empty when neither config file exists', async () => {
    expect(await loadMcpServers(dirs)).toEqual([]);
  });

  test('unions both scopes with scope tags', async () => {
    writeConfig('global', { mcpServers: { github: { command: 'gh-mcp', args: [], env: {} } } });
    writeConfig('local', { mcpServers: { playwright: { command: 'npx', args: ['pw'], env: {} } } });

    const servers = await loadMcpServers(dirs);
    expect(servers.map((server) => server.name)).toEqual(['github', 'playwright']);
    expect(servers.find((s) => s.name === 'github')?.scope).toBe('global');
    expect(servers.find((s) => s.name === 'playwright')?.scope).toBe('local');
  });

  test('local scope wins on a name collision', async () => {
    writeConfig('global', { mcpServers: { shared: { command: 'global-cmd', args: [], env: {} } } });
    writeConfig('local', { mcpServers: { shared: { command: 'local-cmd', args: [], env: {} } } });

    const servers = await loadMcpServers(dirs);
    expect(servers).toHaveLength(1);
    expect(servers[0]?.scope).toBe('local');
    expect(servers[0]?.config).toMatchObject({ command: 'local-cmd' });
  });

  test('parses stdio entries with defaults for missing args/env', async () => {
    writeConfig('global', { mcpServers: { bare: { command: 'server' } } });
    const [server] = await loadMcpServers(dirs);
    expect(server?.config).toEqual({
      transport: 'stdio',
      command: 'server',
      args: [],
      env: {},
    });
  });

  test('parses remote entries with headers', async () => {
    writeConfig('local', {
      mcpServers: {
        remote: {
          type: 'http',
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer x' },
        },
      },
    });
    const [server] = await loadMcpServers(dirs);
    expect(server?.config).toEqual({
      transport: 'remote',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer x' },
    });
  });

  test('throws McpConfigCorruptError on invalid JSON', async () => {
    writeConfig('global', '{ not json');
    await expect(loadMcpServers(dirs)).rejects.toThrow(McpConfigCorruptError);
  });

  test('throws McpConfigCorruptError when mcpServers is missing', async () => {
    writeConfig('global', { servers: {} });
    await expect(loadMcpServers(dirs)).rejects.toThrow(McpConfigCorruptError);
  });

  test('throws McpConfigCorruptError naming an entry with neither command nor url', async () => {
    writeConfig('global', { mcpServers: { broken: { args: [] } } });
    await expect(loadMcpServers(dirs)).rejects.toThrow(/broken/);
  });

  test('throws McpConfigCorruptError on an invalid entry field', async () => {
    writeConfig('global', { mcpServers: { bad: { command: 42 } } });
    await expect(loadMcpServers(dirs)).rejects.toThrow(McpConfigCorruptError);
  });

  test('throws McpConfigCorruptError on an invalid url', async () => {
    writeConfig('local', { mcpServers: { bad: { url: 'not-a-url' } } });
    await expect(loadMcpServers(dirs)).rejects.toThrow(McpConfigCorruptError);
  });
});

describe('getMcpServer', () => {
  test('resolves with local precedence and returns null when missing', async () => {
    writeConfig('global', { mcpServers: { shared: { command: 'global-cmd', args: [], env: {} } } });
    writeConfig('local', { mcpServers: { shared: { command: 'local-cmd', args: [], env: {} } } });
    expect((await getMcpServer('shared', dirs))?.scope).toBe('local');
    expect(await getMcpServer('missing', dirs)).toBeNull();
  });
});

describe('addMcpServer', () => {
  test('creates the global file when it does not exist', async () => {
    await addMcpServer({ name: 'playwright', scope: 'global', config: stdioConfig }, dirs);
    expect(JSON.parse(readRawConfig('global'))).toEqual({
      mcpServers: {
        playwright: {
          command: 'npx',
          args: ['-y', '@playwright/mcp@latest', '--headless'],
          env: { DEBUG: 'pw:mcp*' },
        },
      },
    });
  });

  test('creates the local file under the project .babypanda directory', async () => {
    await addMcpServer({ name: 'local-mcp', scope: 'local', config: stdioConfig }, dirs);
    expect(mcpConfigPaths(dirs).local).toBe(path.join(cwd, '.babypanda', 'mcp.json'));
    expect((await getMcpServer('local-mcp', dirs))?.scope).toBe('local');
  });

  test('writes remote entries in the standard http shape', async () => {
    await addMcpServer({ name: 'remote', scope: 'global', config: remoteConfig }, dirs);
    expect(JSON.parse(readRawConfig('global')).mcpServers.remote).toEqual({
      type: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer token' },
    });
  });

  test('preserves other entries in the same scope file', async () => {
    await addMcpServer({ name: 'one', scope: 'global', config: stdioConfig }, dirs);
    await addMcpServer({ name: 'two', scope: 'global', config: remoteConfig }, dirs);
    const servers = await loadMcpServers(dirs);
    expect(servers.map((server) => server.name)).toEqual(['one', 'two']);
  });

  test('refuses a duplicate name unless force is passed', async () => {
    await addMcpServer({ name: 'dup', scope: 'global', config: stdioConfig }, dirs);
    await expect(
      addMcpServer({ name: 'dup', scope: 'global', config: remoteConfig }, dirs),
    ).rejects.toThrow(McpServerExistsError);
    await addMcpServer({ name: 'dup', scope: 'global', config: remoteConfig, force: true }, dirs);
    expect((await getMcpServer('dup', dirs))?.config.transport).toBe('remote');
  });

  test('the same name may exist in both scopes independently', async () => {
    await addMcpServer({ name: 'same', scope: 'global', config: stdioConfig }, dirs);
    await addMcpServer({ name: 'same', scope: 'local', config: remoteConfig }, dirs);
    expect((await getMcpServer('same', dirs))?.scope).toBe('local');
  });

  test('rejects an invalid server name', async () => {
    await expect(
      addMcpServer({ name: 'bad name!', scope: 'global', config: stdioConfig }, dirs),
    ).rejects.toThrow();
  });
});

describe('removeMcpServer', () => {
  test('removes from the given scope only', async () => {
    await addMcpServer({ name: 'same', scope: 'global', config: stdioConfig }, dirs);
    await addMcpServer({ name: 'same', scope: 'local', config: remoteConfig }, dirs);

    expect(await removeMcpServer('same', 'local', dirs)).toEqual(['local']);
    expect((await getMcpServer('same', dirs))?.scope).toBe('global');
  });

  test('removes from every scope when no scope is given', async () => {
    await addMcpServer({ name: 'same', scope: 'global', config: stdioConfig }, dirs);
    await addMcpServer({ name: 'same', scope: 'local', config: remoteConfig }, dirs);

    expect(await removeMcpServer('same', undefined, dirs)).toEqual(['global', 'local']);
    expect(await loadMcpServers(dirs)).toEqual([]);
  });

  test('throws when the name is not in the requested scope', async () => {
    await addMcpServer({ name: 'here', scope: 'global', config: stdioConfig }, dirs);
    await expect(removeMcpServer('here', 'local', dirs)).rejects.toThrow(McpServerNotFoundError);
    await expect(removeMcpServer('nowhere', undefined, dirs)).rejects.toThrow(
      McpServerNotFoundError,
    );
  });

  test('keeps the remaining entries of the scope file', async () => {
    await addMcpServer({ name: 'one', scope: 'global', config: stdioConfig }, dirs);
    await addMcpServer({ name: 'two', scope: 'global', config: stdioConfig }, dirs);
    await removeMcpServer('one', 'global', dirs);
    expect((await loadMcpServers(dirs)).map((server) => server.name)).toEqual(['two']);
  });
});
