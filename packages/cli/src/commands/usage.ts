/** Name the commands are registered under on the user's machine. */
export const COMMAND_NAME = 'babypanda';

export const USAGE = `BabyPanda - terminal coding agent

Usage:
  ${COMMAND_NAME}                        pick a session in this directory, or start a new one
  ${COMMAND_NAME} new                    start a new session without picking one
  ${COMMAND_NAME} <session-id>           open an existing session
  ${COMMAND_NAME} open <session-id>      open an existing session (explicit form)
  ${COMMAND_NAME} open                   pick a session in this directory
  ${COMMAND_NAME} list                   list the sessions in this directory
  ${COMMAND_NAME} delete <session-id>... delete sessions in this directory
  ${COMMAND_NAME} install                register ${COMMAND_NAME} on this computer
  ${COMMAND_NAME} uninstall              remove that registration
  ${COMMAND_NAME} mcp                    manage external MCP servers (same as: mcp list)
  ${COMMAND_NAME} help                   show this help

A session id may be shortened to any unique prefix of it.

MCP servers:
  mcp add <name> -- <cmd> [args...]   add a local stdio server
  mcp add <name> <url>                add a remote (streamable HTTP) server
  mcp remove <name> [--scope S]       remove a server (default: every scope)
  mcp list [--json]                   list configured servers
  add/remove flags:
    --scope global|local   global (~/.babypanda/mcp.json, default) or
                           local (<project>/.babypanda/mcp.json)
    -e KEY=VALUE           stdio server environment variable (repeatable)
    --header 'Name: Value' remote server header (repeatable)
    --force, -f            overwrite an existing server with the same name

Options:
  list       --json               emit the session list as JSON
  delete     --yes, -y            delete without asking for confirmation
  install    --dir <path>         install into <path> instead of the default
  install    --copy               copy the executable instead of symlinking it
  install    --force, -f          replace an existing installation
  install    --add-to-path        append the install directory to your shell rc
  uninstall  --dir <path>         remove the registration from <path>
  uninstall  --force, -f          remove a registration that is not ours

Connecting an MCP server to a session happens inside the terminal UI with
/mcp (connect, disconnect, and live status); the commands above only manage
the configuration files.

Environment:
  BABY_PANDA_BIN_DIR   default install directory for ${COMMAND_NAME} install
`;

export function printUsage(
	stream: NodeJS.WritableStream = process.stdout,
): void {
	stream.write(`${USAGE}\n`);
}
