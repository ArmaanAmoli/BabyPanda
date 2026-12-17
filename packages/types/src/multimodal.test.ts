import { describe, expect, test } from 'bun:test';
import {
  MultiModalContentSchema,
  Role,
  UserMessageSchema,
  WsEventMessageSchema,
  WsEventTypes,
} from './index';

const PARTS = [
  { type: 'text', text: 'look at [image: image-1.png]' },
  { type: 'image', image: 'data:image/png;base64,AAA=' },
  { type: 'image', image: 'data:image/png;base64,BBB=' },
];

describe('MultiModalContentSchema', () => {
  test('accepts a text part followed by several image parts', () => {
    expect(MultiModalContentSchema.parse(PARTS)).toEqual(PARTS);
  });

  test('rejects parts with an unknown type', () => {
    expect(() => MultiModalContentSchema.parse([{ type: 'video', url: 'x' }])).toThrow();
  });

  test('an image part may carry the file it lives in', () => {
    const withPath = [
      { type: 'image' as const, image: 'data:image/png;base64,AAA=', path: '/tmp/a.png' },
    ];
    expect(MultiModalContentSchema.parse(withPath)).toEqual(withPath);
  });

  test('the file behind an image is optional', () => {
    const withoutPath = [{ type: 'image' as const, image: 'data:image/png;base64,AAA=' }];
    expect(MultiModalContentSchema.parse(withoutPath)).toEqual(withoutPath);
  });
});

describe('UserMessageSchema', () => {
  test('accepts both string and parts-array content', () => {
    expect(UserMessageSchema.parse({ role: Role.user, content: 'plain' })).toEqual({
      role: Role.user,
      content: 'plain',
      isToolResult: false,
    });
    expect(UserMessageSchema.parse({ role: Role.user, content: PARTS })).toEqual({
      role: Role.user,
      content: PARTS,
      isToolResult: false,
    });
  });

  test('isToolResult defaults to false for rows written before the flag existed', () => {
    expect(UserMessageSchema.parse({ role: Role.user, content: 'old' }).isToolResult).toBe(false);
    // And an explicit false round-trips unchanged.
    expect(
      UserMessageSchema.parse({ role: Role.user, content: 'x', isToolResult: false }).isToolResult,
    ).toBe(false);
    expect(
      UserMessageSchema.parse({ role: Role.user, content: 'x', isToolResult: true }).isToolResult,
    ).toBe(true);
  });
});

describe('WsEventMessageSchema', () => {
  test('a user message may carry parts-array content', () => {
    const parsed = WsEventMessageSchema.parse({
      eventType: WsEventTypes.message,
      role: Role.user,
      content: PARTS,
    });
    expect(parsed).toEqual({
      eventType: WsEventTypes.message,
      role: Role.user,
      content: PARTS,
    });
  });

  test('a plain-text user message still parses', () => {
    expect(
      WsEventMessageSchema.parse({
        eventType: WsEventTypes.message,
        role: Role.user,
        content: 'hello',
      }),
    ).toEqual({
      eventType: WsEventTypes.message,
      role: Role.user,
      content: 'hello',
    });
  });
});
