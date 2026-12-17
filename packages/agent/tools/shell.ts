import os from 'os';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'node:path';

export interface ShellResult {
  stdout: string;
  stderr: string;
  error: string;
  code: number | null;
  signal: NodeJS.Signals | null;
}

/**
 * A command started with `isAsync: true`: it keeps running in the background
 * and reports through a log file instead of through the tool result.
 */
export interface BackgroundTask {
  /**
   * Handle for the running process. The model gets it from the shell tool
   * and hands it to `kill_shell` to stop the command.
   */
  id: string;
  /** OS process id of the spawned shell (0 when the process never started). */
  pid: number;
  /** Where the command's stdout and stderr are written. */
  logFilePath: string;
  /** True once the command has exited on its own. */
  readonly exited: boolean;
  /** Stops the command. */
  kill: () => boolean;
  /**
   * Writes to the running command's stdin. False when the command is gone
   * and its stdin is closed.
   */
  write: (data: string) => boolean;
}

export interface ShellArgs {
  command: string;
  /**
   * How long a foreground command may run. A background command has no
   * timeout: it runs until it finishes or it is stopped.
   */
  timeout?: number;
  isAsync?: boolean;
  /**
   * Called with the task id once a background command exits, so the caller
   * can drop its bookkeeping for a process that is no longer running.
   */
  onExit?: (processId: string) => void;
}

/** True when a shell call produced a background task instead of a result. */
export function isBackgroundTask(result: ShellResult | BackgroundTask): result is BackgroundTask {
  return 'kill' in result;
}

/**
 * Stops a background command.
 *
 * The child was spawned detached, so it leads its own process group: killing
 * the group (negative pid) also stops the helpers the command started, which
 * would otherwise keep running as orphans.
 */
function killBackgroundProcess(childProcess: ChildProcess): boolean {
  if (childProcess.exitCode !== null || childProcess.signalCode !== null) return false;
  const pid = childProcess.pid;
  if (process.platform !== 'win32' && pid !== undefined && pid > 0) {
    try {
      process.kill(-pid, 'SIGTERM');
      return true;
    } catch {
      // The group is already gone (ESRCH): fall through to the direct kill.
    }
  }
  try {
    return childProcess.kill('SIGTERM');
  } catch {
    // The process exited between the check above and the signal.
    return false;
  }
}

/** The empty log file a background command writes its output to. */
interface BackgroundLog {
  id: string;
  logFilePath: string;
  logStream: fs.WriteStream;
}

async function createBackgroundLog(): Promise<BackgroundLog> {
  const dirPath = path.join(os.tmpdir(), 'babypanda', 'shell');
  await fs.promises.mkdir(dirPath, { recursive: true });
  const id = randomUUID();
  const logFilePath = path.join(dirPath, id);
  await fs.promises.writeFile(logFilePath, '');
  /*
    Node js event emmitter dont wait for aync event listner to finish before firing the next `data`
    event. If chunks arrive rapidly, multiple `appendFile` will run concurrently causing log lines to write out
    of order or interleave and potentially exhausting OS file descriptors.
    That's why we use `fs.createWriteStream()` with `pipe()`
  */
  return { id, logFilePath, logStream: fs.createWriteStream(logFilePath, { flags: 'a' }) };
}

export async function shell({
  command,
  isAsync = false,
  timeout,
  onExit,
}: ShellArgs): Promise<ShellResult | BackgroundTask> {
  // A background command runs until it finishes or is stopped with
  // `kill_shell`, so it never gets a timeout: a cap that reaches it stops a
  // dev server or a watcher after two minutes.
  const effectiveTimeout = isAsync ? undefined : timeout;

  // The log file is prepared before the command starts: the output pipes are
  // attached the moment the child is spawned, and whatever the child wrote
  // before that would be lost.
  const background = isAsync ? await createBackgroundLog() : null;

  const shell = os.platform() === 'win32' ? 'powershell.exe' : 'bash';
  const childProcess = spawn(command, [], {
    timeout: effectiveTimeout,
    cwd: process.cwd(),
    shell,
    // A new session with no controlling terminal: the child can never open
    // /dev/tty to prompt (sudo, pagers, editors), so it can neither take
    // over the TUI's terminal nor swallow its input — an interactive command
    // fails fast with its error captured instead of hijacking the app.
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  childProcess.stdout.setEncoding('utf8');
  childProcess.stderr.setEncoding('utf8');

  if (background === null) {
    let stdout = '';
    let stderr = '';
    let error = '';

    // A foreground command gets EOF on stdin right away, so a child that
    // reads stdin returns instead of hanging on a pipe nobody writes to.
    childProcess.stdin.end();

    return await new Promise((resolve) => {
      childProcess.stdout.on('data', (data) => {
        stdout += data;
      });

      childProcess.stderr.on('data', (data) => {
        stderr += data;
      });

      childProcess.on('error', (err: Error) => {
        error = err.message;
      });

      childProcess.on('close', (code, signal) => {
        resolve({ stdout, stderr, error, code, signal });
      });
    });
  }

  const { id, logFilePath, logStream } = background;
  /*
    Both streams feed the same file, so neither of them may end it: the first
    one to reach EOF would close the file while the other still has output
    left to write, and that output would be dropped. The log is closed when
    the command is done instead.
  */
  childProcess.stdout.pipe(logStream, { end: false });
  childProcess.stderr.pipe(logStream, { end: false });

  let logClosed = false;
  const closeLog = () => {
    if (logClosed) return;
    logClosed = true;
    logStream.end();
  };
  // A failed log write must not take the agent down with an unhandled stream
  // error; the command itself keeps running either way.
  logStream.on('error', () => {});

  childProcess.on('error', (err: Error) => {
    // A spawn failure (e.g. no shell available) is reported in the log, like
    // any other output of the command.
    logStream.write(`[spawn error] ${err.message}\n`);
    closeLog();
  });

  childProcess.on('close', () => {
    // The command is gone: close its stdin so nothing waits on a pipe that
    // will never be read again.
    childProcess.stdin.end();
    closeLog();
    onExit?.(id);
  });

  /*
    The stdin pipe stays open for the whole life of the command, so a
    command can be written to it later. A broken pipe (the child died) is
    reported by the write itself, not by an unhandled stream error.
  */
  childProcess.stdin.on('error', () => {});

  const write = (data: string): boolean => {
    const stdin = childProcess.stdin;
    if (stdin.destroyed || stdin.writableEnded) return false;
    try {
      // A full buffer is not a failure: the data is queued and written once
      // the child catches up.
      stdin.write(data);
      return true;
    } catch {
      return false;
    }
  };

  return {
    id,
    pid: childProcess.pid ?? 0,
    logFilePath,
    get exited() {
      return childProcess.exitCode !== null || childProcess.signalCode !== null;
    },
    kill: () => killBackgroundProcess(childProcess),
    write,
  };
}
