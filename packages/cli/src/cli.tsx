#!/usr/bin/env node
import React from 'react';
import {render} from 'ink';
import Bun from 'bun';
import {startSession} from './services/requests';
import honoServer, {getServerPort, setServerPort} from '@baby-panda/server';
import {
	activateAlternateScreenBuffer,
	deactivateAlternateScreenBuffer,
	disableBracketedPaste,
	disableKittyKeyboardProtocol,
	disableLineWrapping,
	disableMouseEvents,
	enableBracketedPaste,
	enableKittyKeyboardProtocol,
	enableLineWrapping,
	enableMouseEvents,
} from './utils/terminal/stdio';
import {MouseProvider} from './context/MouseContext';
import {TerminalProvider} from './context/Terminal';
import {SettingsProvider} from './context/Settings';
import {FilteredStdin} from './utils/terminal/filterStdin';
import {ScrollProvider} from './context/Scroll';
import {pandaBannerRows} from './utils/pandaBanner';
import {
	closeDatabase,
	runMigrations,
	syncWAL,
	touchSession,
} from '@baby-panda/db';
import {dispatchSystemCommand} from './commands';
import {getProjectSessions} from './commands/sessionStore';
import {SessionGate} from './components/sessionGate';
import type {SessionSummary} from './commands/sessions';

/*
	System commands (`babypanda list`, `babypanda delete`, `babypanda install`)
	are plain reads and writes against the database, so they are routed before
	the terminal is reconfigured and before the server starts: they must never
	inherit the alternate screen buffer, raw mode, or a WebSocket.
*/
await runMigrations();
await syncWAL();
const dispatch = await dispatchSystemCommand(process.argv.slice(2));
if (dispatch.kind === 'exit') {
	// The handle opened while importing the command modules is closed here
	// rather than by the exit handler below, which is only registered once the
	// terminal UI is really starting.
	closeDatabase();
	process.exit(dispatch.code);
}

const filteredStdin = new FilteredStdin(process.stdin);

function isAddressInUseError(error: unknown) {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		error.code === 'EADDRINUSE'
	);
}

function startServer() {
	let port = getServerPort();
	const portWasConfigured = process.env['BABY_PANDA_PORT'] !== undefined;

	while (port <= 65535) {
		try {
			const server = Bun.serve({...honoServer, port});
			if (server.port === undefined) {
				server.stop();
				throw new Error('BabyPanda server did not report a bound port');
			}
			setServerPort(server.port);
			return server;
		} catch (error) {
			if (portWasConfigured || !isAddressInUseError(error)) {
				throw error;
			}
			port++;
		}
	}

	throw new Error('No available port found for BabyPanda');
}

const server = startServer();
if (typeof Bun !== 'undefined') {
	process.stdin.resume();
	process.stdin.setRawMode?.(true);
}

/*
	since we are using incrimental rendering we need to disable terminal history
	which we can do by switching the terminal to temporary fullscreen view
	1. Immediately switch to the Alternate Screen Buffer
*/
activateAlternateScreenBuffer();
enableKittyKeyboardProtocol();
enableLineWrapping();
enableBracketedPaste();
enableMouseEvents();
const cleanupTerminal = () => {
	disableMouseEvents();
	disableBracketedPaste();
	disableKittyKeyboardProtocol();
	disableLineWrapping();
	if (process.stdin.isTTY) {
		process.stdin.setRawMode?.(false);
	}
	deactivateAlternateScreenBuffer();
	filteredStdin.dispose();
};
let terminalCleanedUp = false;
const cleanup = () => {
	if (terminalCleanedUp) return;
	terminalCleanedUp = true;
	closeDatabase();
	cleanupTerminal();
};
process.on('exit', cleanup);
let serverStopped = false;
const stopServer = () => {
	if (serverStopped) return;
	serverStopped = true;
	server.stop(true);
};
let appUnmount: (() => void) | undefined = undefined;
let shuttingDown = false;
/**
 * Prints the farewell banner to the primary screen. The alternate screen has
 * to be left first, or the rows are discarded with it when the process exits.
 */
const printExitBanner = (sessionId: string) => {
	const columns = process.stdout.columns ?? 80;
	process.stdout.write('\n');
	for (const row of pandaBannerRows(sessionId, columns)) {
		process.stdout.write(`${row}\n`);
	}
};
const shutdown = (exitCode: number, error?: unknown) => {
	if (shuttingDown) return;
	shuttingDown = true;
	cleanup();
	stopServer();
	appUnmount?.();
	// The crash reason is printed after cleanup(): while the alternate screen
	// is still up, anything written to it is discarded when we leave it, so an
	// earlier write would make a crash look silent.
	if (error !== undefined) {
		console.error('BabyPanda stopped unexpectedly:', error);
	}
	// only a clean exit gets the farewell; a crash keeps its error visible,
	// and leaving the picker without opening anything has no session to name
	if (exitCode === 0 && initialSessionId !== null) {
		printExitBanner(initialSessionId);
	}
	process.exit(exitCode);
};
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0));
process.on('uncaughtException', error => shutdown(1, error));
process.on('unhandledRejection', reason => shutdown(1, reason));
/*
	The dispatch already resolved the session to open, if any. A bare `babypanda`
	used to always create one; with sessions already in the directory it opens
	the picker instead, so the session — and the provider tree that reads it —
	only comes into existence once the user has chosen.
*/
let initialSessionId = dispatch.kind === 'session' ? dispatch.sessionId : null;
let pickerSessions: SessionSummary[] | null = null;
let pickerLoadError: string | null = null;

if (initialSessionId !== null) {
	// Opening a session is using it, whichever form named it.
	await touchSession(initialSessionId);
}

if (
	initialSessionId === null &&
	dispatch.kind === 'none' &&
	process.stdin.isTTY
) {
	try {
		const sessions = await getProjectSessions();
		// An empty directory has nothing to pick, so it starts a session as it
		// always did.
		if (sessions.length > 0) {
			pickerSessions = sessions;
		}
	} catch (error) {
		// The picker reports this rather than the process dying here: the user
		// can still start a new session, which is the one action that does not
		// need the list.
		pickerLoadError = String(error);
	}
}

if (
	initialSessionId === null &&
	pickerSessions === null &&
	pickerLoadError === null
) {
	initialSessionId = await startSession();
}

const {waitUntilExit, unmount} = render(
	<>
		<SettingsProvider>
			<TerminalProvider filteredStdin={filteredStdin}>
				<MouseProvider filteredStdin={filteredStdin}>
					<ScrollProvider>
						<SessionGate
							sessionId={initialSessionId}
							sessions={pickerSessions}
							loadError={pickerLoadError}
							onSessionOpened={id => {
								// The farewell banner names the session that was
								// actually open, which is only known once the
								// picker has been used.
								initialSessionId = id;
							}}
						/>
					</ScrollProvider>
				</MouseProvider>
			</TerminalProvider>
		</SettingsProvider>
	</>,
	{
		alternateScreen: true,
		incrementalRendering: true, // we dont want ink to erase the entire terminal and repaint it will cause filckering
		// Ink's own Ctrl+C handling compares the raw chunk against '\x03', so it
		// misses a Kitty-protocol key report and any chunk that carries Ctrl+C
		// alongside another byte. It also swallows the parsed form inside
		// useInput when this flag is on. App handles the key itself instead.
		exitOnCtrlC: false,
		stdin: filteredStdin as unknown as NodeJS.ReadStream,
	},
);

appUnmount = unmount;
await waitUntilExit();
stopServer();
// Ink has unmounted, so the alternate screen can be left and the farewell
// banner written to the primary screen, where it survives the exit.
cleanup();
if (initialSessionId !== null) {
	printExitBanner(initialSessionId);
}

process.exit(0);
