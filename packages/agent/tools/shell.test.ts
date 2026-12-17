import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { shell, isBackgroundTask, type BackgroundTask, type ShellResult } from './shell';

/** Runs a foreground command and fails the test if it went to the background. */
async function run(command: string, timeout?: number): Promise<ShellResult> {
  const result = await shell({ command, timeout });
  if (isBackgroundTask(result)) throw new Error('expected a foreground result');
  return result;
}

/** Starts a background command and fails the test if it did not. */
async function runInBackground(command: string): Promise<BackgroundTask> {
  const result = await shell({ command, isAsync: true });
  if (!isBackgroundTask(result)) throw new Error('expected a background task');
  return result;
}

/** Waits until the background command has exited. */
async function waitForExit(task: BackgroundTask, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!task.exited) {
    if (Date.now() > deadline) throw new Error('the background command did not exit in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Waits until the log file holds the expected text. */
async function waitForLog(task: BackgroundTask, expected: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  let log = '';
  while (Date.now() < deadline) {
    log = await readFile(task.logFilePath, 'utf8');
    if (log.includes(expected)) return log;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`the log file never held "${expected}": ${log}`);
}

/**
 * The shell tool runs inside the TUI, so its children must never be able to
 * touch the terminal: no controlling terminal (nothing can open /dev/tty to
 * prompt) and stdin at EOF (nothing can hang waiting for input).
 */
describe('shell', () => {
  test('captures stdout, stderr and the exit code', async () => {
    const result = await run('echo out; echo err 1>&2; exit 3');
    expect(result.stdout.trim()).toBe('out');
    expect(result.stderr.trim()).toBe('err');
    expect(result.code).toBe(3);
    expect(result.error).toBe('');
  });

  test('a command that reads stdin gets EOF instead of hanging', async () => {
    // With a piped-but-never-written stdin this would block until the
    // timeout; with /dev/null it returns immediately.
    const result = await run('cat', 5000);
    expect(result.stdout).toBe('');
    expect(result.code).toBe(0);
  });

  test('a child cannot open the controlling terminal', async () => {
    // sudo, pagers and editors all prompt through /dev/tty. In a new session
    // there is no controlling terminal, so the open fails and the command
    // reports it instead of taking over the TUI.
    const result = await run('exec 3>/dev/tty && echo HAVE_TTY || echo NO_TTY', 5000);
    expect(result.stdout.trim()).toBe('NO_TTY');
  });

  test('a missing command reports the error instead of throwing', async () => {
    const result = await run('definitely-not-a-real-command-xyz');
    expect(result.code).not.toBe(0);
    expect(`${result.error}${result.stderr}`).toMatch(/not found|ENOENT/i);
  });

  test('the timeout kills a runaway command', async () => {
    const result = await run('sleep 30', 300);
    expect(result.signal).toBe('SIGTERM');
  });
});

describe('background shell', () => {
  test('writes stdout and stderr to a log file instead of the tool result', async () => {
    const task = await runInBackground('echo out; echo err 1>&2');

    expect(task.id).toBeString();
    expect(task.pid).toBeGreaterThan(0);
    expect(task.logFilePath).toContain(task.id);

    const log = await waitForLog(task, 'err');
    expect(log).toContain('out');
    expect(log).toContain('err');
    await waitForExit(task);
  });

  test('kill stops the command', async () => {
    const task = await runInBackground('sleep 30');

    expect(task.exited).toBe(false);
    expect(task.kill()).toBe(true);
    await waitForExit(task);
    // The process is gone: a second kill has nothing left to stop.
    expect(task.kill()).toBe(false);
  });

  test('a background command is not stopped by a timeout', async () => {
    // The timeout belongs to a foreground command. A background one runs
    // until it finishes or until it is killed, so a cap that reached it
    // would stop a dev server after two minutes.
    const result = await shell({ command: 'sleep 1', isAsync: true, timeout: 100 });
    if (!isBackgroundTask(result)) throw new Error('expected a background task');

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(result.exited).toBe(false);

    result.kill();
  });

  test('reports the exit of a command that finished on its own', async () => {
    const exited: string[] = [];
    const result = await shell({
      command: 'echo done',
      isAsync: true,
      onExit: (processId) => exited.push(processId),
    });
    if (!isBackgroundTask(result)) throw new Error('expected a background task');

    await waitForExit(result);
    // The caller is told which process is gone, so it can drop its bookkeeping.
    const deadline = Date.now() + 10_000;
    while (exited.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(exited).toEqual([result.id]);
  });

  test('write sends a command to the running process', async () => {
    // `cat` reads its stdin and writes it back out, so the log shows what
    // was sent to it.
    const task = await runInBackground('cat');

    expect(task.write('hello\n')).toBe(true);
    const log = await waitForLog(task, 'hello');
    expect(log).toContain('hello');

    task.kill();
  });

  test('write reports a process that is gone', async () => {
    const task = await runInBackground('echo done');
    await waitForExit(task);

    // The command is over, so its stdin is closed: there is nothing left to
    // write to.
    expect(task.write('hello\n')).toBe(false);
  });
});
