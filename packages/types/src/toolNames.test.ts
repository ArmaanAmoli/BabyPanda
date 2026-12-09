import { describe, expect, test } from 'bun:test';
import { ToolNameSchema } from './index';

describe('ToolNameSchema', () => {
  test('accepts any non-empty tool name, builtin or external', () => {
    for (const name of ['shell', 'read', 'mcp__playwright__browser_click', 'some_future_tool']) {
      expect(ToolNameSchema.parse(name)).toBe(name);
    }
  });

  test('rejects non-strings', () => {
    expect(ToolNameSchema.safeParse(42).success).toBe(false);
    expect(ToolNameSchema.safeParse(undefined).success).toBe(false);
  });
});