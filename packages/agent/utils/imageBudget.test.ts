import { describe, expect, test } from 'bun:test';
import { Role } from '@baby-panda/types';
import type { ProviderMessagesArray } from '../client';
import { capImagesForRequest } from './imageBudget';

function imagePart(url: string) {
  return { type: 'image_url' as const, image_url: { url } };
}

function textPart(text: string) {
  return { type: 'text' as const, text };
}

/** The exact placeholder the cap substitutes for an image part. */
function placeholder(maxImages: number) {
  return (
    `[image omitted: this request already carries the maximum of ${maxImages} images. ` +
    'Call view_image again to see it.]'
  );
}

describe('capImagesForRequest', () => {
  test('under the limit returns the input unchanged', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: 'plain text' },
    ];
    expect(capImagesForRequest(messages, 4)).toBe(messages);
  });

  test('exactly at the limit returns the input unchanged', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4')] },
    ];
    expect(capImagesForRequest(messages, 4)).toBe(messages);
  });

  test('over the limit replaces the oldest images with the placeholder and keeps the newest', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4'), imagePart('img-5')] },
    ];
    // 5 images against a budget of 4: only the oldest one is replaced.
    const capped = capImagesForRequest(messages, 4);
    expect(capped).toEqual([
      { role: Role.user, content: [textPart(placeholder(4)), imagePart('img-2')] },
      { role: Role.user, content: [imagePart('img-3'), imagePart('img-4'), imagePart('img-5')] },
    ]);
    // The newest four are intact, in order.
    const imageUrls = capped.flatMap((message) =>
      message.role === Role.user && Array.isArray(message.content)
        ? message.content.flatMap((part) => (part.type === 'image_url' ? [part.image_url.url] : []))
        : [],
    );
    expect(imageUrls).toEqual(['img-2', 'img-3', 'img-4', 'img-5']);
    // A message that lost nothing keeps its identity.
    expect(capped[1]).toBe(messages[1]);
  });

  test('a message whose only part was an image still ends up with a non-empty content array', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1')] },
      {
        role: Role.user,
        content: [imagePart('img-2'), imagePart('img-3'), imagePart('img-4'), imagePart('img-5')],
      },
    ];
    const capped = capImagesForRequest(messages, 4);
    // The lone image became the placeholder instead of the array being emptied.
    expect(capped[0]).toEqual({ role: Role.user, content: [textPart(placeholder(4))] });
    for (const message of capped) {
      if (message.role === Role.user && Array.isArray(message.content)) {
        expect(message.content.length).toBeGreaterThan(0);
      }
    }
  });

  test('the input array and its messages are not mutated', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.user, content: [imagePart('img-1'), imagePart('img-2')] },
      { role: Role.assistant, content: 'answer', reasoning_content: '', tool_calls: [] },
    ];
    const snapshot = structuredClone(messages);
    const capped = capImagesForRequest(messages, 1);
    expect(messages).toEqual(snapshot);
    // The cap still applied to the returned copy: 2 images against a budget
    // of 1 replaces only the oldest one.
    expect(capped).not.toBe(messages);
    expect(capped[0]).toEqual({
      role: Role.user,
      content: [textPart(placeholder(1)), imagePart('img-2')],
    });
  });

  test('non-user messages pass through untouched even when the cap applies', () => {
    const messages: ProviderMessagesArray = [
      { role: Role.system, content: 'sys' },
      {
        role: Role.user,
        content: [imagePart('img-1'), imagePart('img-2'), imagePart('img-3'), imagePart('img-4')],
      },
      { role: Role.assistant, content: 'answer', reasoning_content: '', tool_calls: [] },
      { role: Role.tool, content: 'result', tool_call_id: 'call-1' },
      { role: Role.user, content: [imagePart('img-5')] },
    ];
    // 5 images against a budget of 4: the oldest (img-1) is replaced.
    const capped = capImagesForRequest(messages, 4);
    expect(capped[0]).toBe(messages[0]);
    expect(capped[2]).toBe(messages[2]);
    expect(capped[3]).toBe(messages[3]);
    expect(capped[1]).toEqual({
      role: Role.user,
      content: [
        textPart(placeholder(4)),
        imagePart('img-2'),
        imagePart('img-3'),
        imagePart('img-4'),
      ],
    });
    expect(capped[4]).toBe(messages[4]);
  });
});
