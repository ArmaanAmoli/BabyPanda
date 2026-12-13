import {describe, expect, test} from 'bun:test';
import {parseMcpCommand} from './mcpCommand';

describe('parseMcpCommand: list', () => {
	test('a bare mcp command lists', () => {
		expect(parseMcpCommand([])).toEqual({kind: 'list', json: false});
		expect(parseMcpCommand(['list'])).toEqual({kind: 'list', json: false});
		expect(parseMcpCommand(['ls', '--json'])).toEqual({
			kind: 'list',
			json: true,
		});
	});
});

describe('parseMcpCommand: add (stdio)', () => {
	test('everything after -- is the command and its arguments, verbatim', () => {
		expect(
			parseMcpCommand([
				'add',
				'playwright',
				'--',
				'npx',
				'@playwright/mcp@latest',
				'--headless',
				'--port=1234',
			]),
		).toEqual({
			kind: 'add',
			name: 'playwright',
			scope: 'global',
			force: false,
			config: {
				transport: 'stdio',
				command: 'npx',
				args: ['@playwright/mcp@latest', '--headless', '--port=1234'],
				env: {},
			},
		});
	});

	test('repeatable -e flags build the environment', () => {
		const command = parseMcpCommand([
			'add',
			'playwright',
			'-e',
			'DEBUG=pw:mcp*',
			'-e',
			'PLAYWRIGHT_BROWSERS_PATH=/home/me/.cache',
			'--',
			'npx',
			'@playwright/mcp@latest',
		]);
		expect(command.kind === 'add' && command.config).toEqual({
			transport: 'stdio',
			command: 'npx',
			args: ['@playwright/mcp@latest'],
			env: {DEBUG: 'pw:mcp*', PLAYWRIGHT_BROWSERS_PATH: '/home/me/.cache'},
		});
	});

	test('flags may appear before the name and the separator', () => {
		const command = parseMcpCommand([
			'add',
			'--scope',
			'local',
			'--force',
			'db',
			'--',
			'node',
			'server.js',
		]);
		expect(command).toMatchObject({name: 'db', scope: 'local', force: true});
	});

	test('--scope=inline form works', () => {
		const command = parseMcpCommand([
			'add',
			'--scope=local',
			'db',
			'--',
			'node',
			's.js',
		]);
		expect(command.kind === 'add' && command.scope).toBe('local');
	});
});

describe('parseMcpCommand: add (remote)', () => {
	test('a URL positional means a remote server', () => {
		expect(
			parseMcpCommand(['add', 'linear', 'https://mcp.linear.app/mcp']),
		).toEqual({
			kind: 'add',
			name: 'linear',
			scope: 'global',
			force: false,
			config: {
				transport: 'remote',
				url: 'https://mcp.linear.app/mcp',
				headers: {},
			},
		});
	});

	test('repeatable --header flags build the headers', () => {
		const command = parseMcpCommand([
			'add',
			'linear',
			'--header',
			'Authorization: Bearer token',
			'--header=X-Team: core',
			'https://mcp.linear.app/mcp',
		]);
		expect(command.kind === 'add' && command.config).toEqual({
			transport: 'remote',
			url: 'https://mcp.linear.app/mcp',
			headers: {Authorization: 'Bearer token', 'X-Team': 'core'},
		});
	});

	test('a URL after -- is still a stdio command, not a remote server', () => {
		const command = parseMcpCommand([
			'add',
			'weird',
			'--',
			'curl',
			'https://example.com',
		]);
		expect(command.kind === 'add' && command.config).toMatchObject({
			transport: 'stdio',
			command: 'curl',
		});
	});
});

describe('parseMcpCommand: remove / connect / disconnect', () => {
	test('remove with and without a scope', () => {
		expect(parseMcpCommand(['remove', 'playwright'])).toEqual({
			kind: 'remove',
			name: 'playwright',
		});
		expect(parseMcpCommand(['rm', 'playwright', '--scope', 'local'])).toEqual({
			kind: 'remove',
			name: 'playwright',
			scope: 'local',
		});
	});

	test('connect and disconnect take a name', () => {
		expect(parseMcpCommand(['connect', 'playwright'])).toEqual({
			kind: 'connect',
			name: 'playwright',
		});
		expect(parseMcpCommand(['disconnect', 'playwright'])).toEqual({
			kind: 'disconnect',
			name: 'playwright',
		});
	});
});

describe('parseMcpCommand: errors', () => {
	test('unknown subcommand', () => {
		expect(parseMcpCommand(['frobnicate'])).toMatchObject({kind: 'error'});
	});

	test('add without a name', () => {
		expect(parseMcpCommand(['add', '--', 'npx'])).toMatchObject({
			kind: 'error',
		});
	});

	test('add with neither a URL nor a command', () => {
		expect(parseMcpCommand(['add', 'playwright'])).toMatchObject({
			kind: 'error',
		});
	});

	test('add with an empty command after --', () => {
		expect(parseMcpCommand(['add', 'playwright', '--'])).toMatchObject({
			kind: 'error',
		});
	});

	test('invalid server name', () => {
		expect(parseMcpCommand(['add', 'bad name!', '--', 'npx'])).toMatchObject({
			kind: 'error',
		});
	});

	test('invalid scope', () => {
		expect(
			parseMcpCommand(['add', 'db', '--scope', 'nope', '--', 'node']),
		).toMatchObject({
			kind: 'error',
		});
		expect(parseMcpCommand(['remove', 'db', '--scope', 'nope'])).toMatchObject({
			kind: 'error',
		});
	});

	test('-e and --header need a value', () => {
		expect(parseMcpCommand(['add', 'db', '-e', '--', 'node'])).toMatchObject({
			kind: 'error',
		});
		expect(parseMcpCommand(['add', 'db', '--header'])).toMatchObject({
			kind: 'error',
		});
	});

	test('unknown option', () => {
		expect(parseMcpCommand(['add', 'db', '--wat', '--', 'node'])).toMatchObject(
			{kind: 'error'},
		);
	});

	test('remove and connect need a name', () => {
		expect(parseMcpCommand(['remove'])).toMatchObject({kind: 'error'});
		expect(parseMcpCommand(['connect'])).toMatchObject({kind: 'error'});
	});
});
