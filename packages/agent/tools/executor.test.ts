import { describe, expect, test } from 'bun:test';
import { resolveShellTimeout } from './executor';

describe('resolveShellTimeout', () => {
  test('a foreground command runs under the default timeout', () => {
    // The parsed schema fills the default in, and a foreground command
    // takes it.
    expect(resolveShellTimeout({}, 120000, false)).toBe(120000);
    expect(resolveShellTimeout({ timeout: 5000 }, 5000, false)).toBe(5000);
  });

  test('a background command runs until it finishes unless a timeout was asked for', () => {
    // The default must not reach a background command: it would stop a
    // dev server or a watcher after two minutes.
    expect(resolveShellTimeout({}, 120000, true)).toBeUndefined();
    expect(resolveShellTimeout({ timeout: 600000 }, 600000, true)).toBe(600000);
  });

  test('a timeout that is not a number is no timeout', () => {
    expect(resolveShellTimeout({ timeout: '600000' }, 120000, true)).toBeUndefined();
  });
});
