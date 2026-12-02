import { describe, expect, test } from 'bun:test';
import { TOOL_NAMES, ToolNameSchema } from './index';

describe('tool names', () => {
  test('every advertised tool name parses', () => {
    for (const name of TOOL_NAMES) {
      expect(ToolNameSchema.parse(name)).toBe(name);
    }
  });

  test('an unknown tool name is rejected', () => {
    expect(ToolNameSchema.safeParse('not_a_tool').success).toBe(false);
  });
});
