import { describe, expect, test } from 'bun:test';
import { shell } from './shell';

/**
 * The shell tool runs inside the TUI, so its children must never be able to
 * touch the terminal: no controlling terminal (nothing can open /dev/tty to
 * prompt) and stdin at EOF (nothing can hang waiting for input).
 */
describe('shell', () => {
  test('captures stdout, stderr and the exit code', async () => {
    const result = await shell('echo out; echo err 1>&2; exit 3');
    expect(result.stdout.trim()).toBe('out');
    expect(result.stderr.trim()).toBe('err');
    expect(result.code).toBe(3);
    expect(result.error).toBe('');
  });

  test('a command that reads stdin gets EOF instead of hanging', async () => {
    // With a piped-but-never-written stdin this would block until the
    // timeout; with /dev/null it returns immediately.
    const result = await shell('cat', 5000);
    expect(result.stdout).toBe('');
    expect(result.code).toBe(0);
  });

  test('a child cannot open the controlling terminal', async () => {
    // sudo, pagers and editors all prompt through /dev/tty. In a new session
    // there is no controlling terminal, so the open fails and the command
    // reports it instead of taking over the TUI.
    const result = await shell('exec 3>/dev/tty && echo HAVE_TTY || echo NO_TTY', 5000);
    expect(result.stdout.trim()).toBe('NO_TTY');
  });

  test('a missing command reports the error instead of throwing', async () => {
    const result = await shell('definitely-not-a-real-command-xyz');
    expect(result.code).not.toBe(0);
    expect(`${result.error}${result.stderr}`).toMatch(/not found|ENOENT/i);
  });

  test('the timeout kills a runaway command', async () => {
    const result = await shell('sleep 30', 300);
    expect(result.signal).toBe('SIGTERM');
  });
});
