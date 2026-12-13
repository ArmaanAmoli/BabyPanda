import {
	loadMcpServers,
	addMcpServer,
	removeMcpServer,
	mcpConfigPaths,
	type ConfiguredMcpServer,
} from '@baby-panda/utils';
import {parseMcpCommand} from '../utils/commands/mcpCommand';

/**
 * `babypanda mcp add|remove|list` — manages the MCP server configuration
 * files outside the terminal UI, like the other system commands.
 *
 * Connecting and disconnecting are deliberately not available here: a
 * connection lives in the running server process, so those actions belong to
 * `/mcp` inside a session.
 */
export async function mcpCommand(args: readonly string[]): Promise<number> {
	const command = parseMcpCommand(args);

	switch (command.kind) {
		case 'list':
			return listServers(command.json);

		case 'add': {
			try {
				await addMcpServer({
					name: command.name,
					scope: command.scope,
					config: command.config,
					force: command.force,
				});
			} catch (error) {
				process.stderr.write(`babypanda: ${errorMessage(error)}\n`);
				return 1;
			}
			process.stdout.write(
				`added MCP server "${command.name}" to the ${command.scope} config (${mcpConfigPaths()[command.scope]})\n`,
			);
			return 0;
		}

		case 'remove': {
			let removed: string[];
			try {
				removed = await removeMcpServer(command.name, command.scope);
			} catch (error) {
				process.stderr.write(`babypanda: ${errorMessage(error)}\n`);
				return 1;
			}
			process.stdout.write(
				`removed MCP server "${command.name}" from: ${removed.join(', ')}\n`,
			);
			return 0;
		}

		case 'connect':
		case 'disconnect':
			process.stderr.write(
				`babypanda: "${command.kind}" needs a running session — use /mcp inside the terminal UI\n`,
			);
			return 1;

		case 'error':
			process.stderr.write(`babypanda: ${command.message}\n`);
			return 1;
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function serverTarget(server: ConfiguredMcpServer): string {
	if (server.config.transport === 'stdio') {
		return [server.config.command, ...server.config.args].join(' ');
	}
	return server.config.url;
}

async function listServers(json: boolean): Promise<number> {
	let servers: ConfiguredMcpServer[];
	try {
		servers = await loadMcpServers();
	} catch (error) {
		process.stderr.write(`babypanda: ${errorMessage(error)}\n`);
		return 1;
	}

	if (json) {
		process.stdout.write(
			`${JSON.stringify(
				servers.map(server => ({
					name: server.name,
					scope: server.scope,
					transport: server.config.transport,
					...(server.config.transport === 'stdio'
						? {
								command: server.config.command,
								args: server.config.args,
								env: server.config.env,
							}
						: {url: server.config.url, headers: server.config.headers}),
				})),
				null,
				2,
			)}\n`,
		);
		return 0;
	}

	if (servers.length === 0) {
		process.stdout.write('no MCP servers configured\n');
		return 0;
	}

	const rows = servers.map(server => [
		server.name,
		server.scope,
		server.config.transport,
		serverTarget(server),
	]);
	const headers = ['NAME', 'SCOPE', 'TRANSPORT', 'TARGET'];
	const widths = headers.map((header, index) =>
		Math.max(header.length, ...rows.map(row => row[index]!.length)),
	);
	const line = (cells: string[]) =>
		cells
			.map((cell, index) => cell.padEnd(widths[index]!))
			.join('  ')
			.trimEnd();
	process.stdout.write(`${line(headers)}\n`);
	for (const row of rows) {
		process.stdout.write(`${line(row)}\n`);
	}
	return 0;
}
