import { describe, expect, test } from 'bun:test';
import { ToolNameSchema, mcpToolName, parseMcpToolName, MCP_TOOL_PREFIX } from './index';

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

describe('mcp tool names', () => {
  test('builds and parses the mcp__<server>__<tool> form', () => {
    expect(mcpToolName('playwright', 'browser_click')).toBe('mcp__playwright__browser_click');
    expect(parseMcpToolName('mcp__playwright__browser_click')).toEqual({
      server: 'playwright',
      tool: 'browser_click',
    });
  });

  test('tool names may themselves contain double underscores', () => {
    expect(parseMcpToolName('mcp__server__do__thing')).toEqual({
      server: 'server',
      tool: 'do__thing',
    });
  });

  test('returns null for builtin and malformed names', () => {
    expect(parseMcpToolName('shell')).toBeNull();
    expect(parseMcpToolName('mcp__')).toBeNull();
    expect(parseMcpToolName('mcp___tool')).toBeNull();
    expect(parseMcpToolName(`${MCP_TOOL_PREFIX}server__`)).toBeNull();
  });
});
