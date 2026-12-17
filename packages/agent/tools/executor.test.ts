import { describe, expect, test } from 'bun:test';
import { resolveShellTimeout } from './executor';

describe('resolveShellTimeout', () => {
  test('a foreground command runs under the default timeout', () => {
    // The parsed schema fills the default in, and a foreground command
    // takes it.
    expect(resolveShellTimeout(120000, false)).toBe(120000);
    expect(resolveShellTimeout(5000, false)).toBe(5000);
  });

  test('a background command has no timeout at all', () => {
    // The default must not reach a background command: it would stop a dev
    // server or a watcher after two minutes. The model fills the argument
    // in on its own, so even a number it sent is not applied — there is no
    // way to tell a number the model meant from one the provider supplied.
    expect(resolveShellTimeout(120000, true)).toBeUndefined();
    expect(resolveShellTimeout(600000, true)).toBeUndefined();
  });

  test('a foreground command without a timeout has none', () => {
    expect(resolveShellTimeout(undefined, false)).toBeUndefined();
  });
});
