import {
	McpScopeSchema,
	McpServerConfigSchema,
	McpServerNameSchema,
	type McpScope,
	type McpServerConfig,
} from '@baby-panda/types';

/**
 * The `babypanda mcp ...` / `/mcp ...` grammar, shared verbatim by the CLI
 * system command and the TUI handler so both accept exactly the same input.
 *
 *   add <name> [--scope global|local] [-e KEY=VALUE]… [--header 'K: V']…
 *       [--force] -- <command> [args…]        (stdio server)
 *   add <name> [--scope global|local] [--header 'K: V']… <https://url>
 *                                                 (remote server)
 *   remove <name> [--scope global|local]
 *   list [--json]
 *   connect <name>
 *   disconnect <name>
 */

export type McpCommand =
	| {kind: 'list'; json: boolean}
	| {
			kind: 'add';
			name: string;
			scope: McpScope;
			config: McpServerConfig;
			force: boolean;
	  }
	| {kind: 'remove'; name: string; scope?: McpScope}
	| {kind: 'connect'; name: string}
	| {kind: 'disconnect'; name: string}
	| {kind: 'error'; message: string};

const URL_PATTERN = /^https?:\/\//i;

function parseKeyValue(
	flag: string,
	value: string,
	separator: string,
	label: string,
): {key: string; value: string} {
	const index = value.indexOf(separator);
	if (index <= 0) {
		throw new Error(`${flag} expects ${label} ("KEY${separator}VALUE")`);
	}
	return {
		key: value.slice(0, index).trim(),
		value: value.slice(index + 1).trim(),
	};
}

export function parseMcpCommand(args: readonly string[]): McpCommand {
	const [subcommand, ...rest] = args;
	switch (subcommand) {
		case undefined:
		case 'list':
		case 'ls':
			return {kind: 'list', json: rest.includes('--json')};
		case 'connect':
		case 'disconnect': {
			const name = rest.find(argument => !argument.startsWith('-'));
			if (name === undefined) {
				return {kind: 'error', message: `${subcommand} needs a server name`};
			}
			return {kind: subcommand, name};
		}
		case 'remove':
		case 'rm':
			return parseRemove(rest);
		case 'add':
			return parseAdd(rest);
		default:
			return {
				kind: 'error',
				message: `unknown mcp subcommand "${subcommand}" (expected add, remove, list, connect or disconnect)`,
			};
	}
}

function parseRemove(args: readonly string[]): McpCommand {
	let scope: McpScope | undefined;
	let name: string | undefined;
	for (let index = 0; index < args.length; index++) {
		const argument = args[index]!;
		if (argument === '--scope') {
			const parsed = McpScopeSchema.safeParse(args[index + 1]);
			if (!parsed.success) {
				return {kind: 'error', message: '--scope must be "global" or "local"'};
			}
			scope = parsed.data;
			index++;
			continue;
		}
		if (argument.startsWith('--scope=')) {
			const parsed = McpScopeSchema.safeParse(
				argument.slice('--scope='.length),
			);
			if (!parsed.success) {
				return {kind: 'error', message: '--scope must be "global" or "local"'};
			}
			scope = parsed.data;
			continue;
		}
		if (argument.startsWith('-')) {
			return {kind: 'error', message: `unknown option ${argument}`};
		}
		name ??= argument;
	}
	if (name === undefined) {
		return {kind: 'error', message: 'remove needs a server name'};
	}
	return {kind: 'remove', name, ...(scope !== undefined ? {scope} : {})};
}

function parseAdd(args: readonly string[]): McpCommand {
	// Everything after `--` is the stdio command and its arguments, verbatim.
	const separator = args.indexOf('--');
	const head = separator === -1 ? args : args.slice(0, separator);
	const command = separator === -1 ? undefined : args.slice(separator + 1);

	let name: string | undefined;
	let url: string | undefined;
	let scope: McpScope = 'global';
	let force = false;
	const env: Record<string, string> = {};
	const headers: Record<string, string> = {};

	for (let index = 0; index < head.length; index++) {
		const argument = head[index]!;
		if (argument === '--force' || argument === '-f') {
			force = true;
			continue;
		}
		if (argument === '--scope') {
			const value = head[index + 1];
			const parsed = McpScopeSchema.safeParse(value);
			if (!parsed.success) {
				return {kind: 'error', message: '--scope must be "global" or "local"'};
			}
			scope = parsed.data;
			index++;
			continue;
		}
		if (argument.startsWith('--scope=')) {
			const parsed = McpScopeSchema.safeParse(
				argument.slice('--scope='.length),
			);
			if (!parsed.success) {
				return {kind: 'error', message: '--scope must be "global" or "local"'};
			}
			scope = parsed.data;
			continue;
		}
		if (argument === '-e' || argument.startsWith('-e')) {
			const inline = argument.length > 2 ? argument.slice(2) : head[index + 1];
			if (inline === undefined) {
				return {kind: 'error', message: '-e expects KEY=VALUE'};
			}
			try {
				const {key, value} = parseKeyValue('-e', inline, '=', 'KEY=VALUE');
				env[key] = value;
			} catch (error) {
				return {
					kind: 'error',
					message: error instanceof Error ? error.message : String(error),
				};
			}
			if (argument.length <= 2) index++;
			continue;
		}
		if (argument === '--header' || argument.startsWith('--header=')) {
			const inline = argument.startsWith('--header=')
				? argument.slice('--header='.length)
				: head[index + 1];
			if (inline === undefined) {
				return {kind: 'error', message: '--header expects "Name: Value"'};
			}
			try {
				const {key, value} = parseKeyValue(
					'--header',
					inline,
					':',
					'Name: Value',
				);
				headers[key] = value;
			} catch (error) {
				return {
					kind: 'error',
					message: error instanceof Error ? error.message : String(error),
				};
			}
			if (!argument.startsWith('--header=')) index++;
			continue;
		}
		if (argument.startsWith('-')) {
			return {kind: 'error', message: `unknown option ${argument}`};
		}
		if (URL_PATTERN.test(argument)) {
			url ??= argument;
			continue;
		}
		name ??= argument;
	}

	if (name === undefined) {
		return {kind: 'error', message: 'add needs a server name'};
	}
	const validatedName = McpServerNameSchema.safeParse(name);
	if (!validatedName.success) {
		return {
			kind: 'error',
			message: `invalid server name: ${validatedName.error.issues[0]?.message ?? name}`,
		};
	}

	let config: McpServerConfig;
	if (command !== undefined) {
		const [executable, ...commandArgs] = command;
		if (executable === undefined || executable.length === 0) {
			return {
				kind: 'error',
				message: 'the -- separator must be followed by a command',
			};
		}
		config = {transport: 'stdio', command: executable, args: commandArgs, env};
	} else if (url !== undefined) {
		config = {transport: 'remote', url, headers};
	} else {
		return {
			kind: 'error',
			message: 'add needs either a URL or a command after "--"',
		};
	}

	const validatedConfig = McpServerConfigSchema.safeParse(config);
	if (!validatedConfig.success) {
		return {
			kind: 'error',
			message: `invalid server config: ${validatedConfig.error.issues[0]?.message ?? 'unknown'}`,
		};
	}

	return {
		kind: 'add',
		name: validatedName.data,
		scope,
		config: validatedConfig.data,
		force,
	};
}
