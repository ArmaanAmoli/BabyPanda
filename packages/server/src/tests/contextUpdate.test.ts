import { describe, expect, test } from 'bun:test';
import { ReasoningEffort } from '@baby-panda/types';
import { ProvidersEnum } from '@agent/config/models';
import { buildContextUpdatePayload, type ModelState } from '../contextUpdate';

const baseState: ModelState = {
  provider: ProvidersEnum.Nvidia,
  model: 'some-model',
  contextWindow: 128_000,
  contextWindowUsed: 1_234,
  reasoningEffort: ReasoningEffort.medium,
  reasoningEfforts: [ReasoningEffort.low, ReasoningEffort.medium],
  bypassPermissions: true,
};

describe('buildContextUpdatePayload', () => {
  test('omits bypassPermissions regardless of its value', () => {
    for (const bypassPermissions of [true, false]) {
      const payload = buildContextUpdatePayload({ ...baseState, bypassPermissions });
      expect('bypassPermissions' in payload).toBe(false);
    }
  });

  test('preserves every other model/context field', () => {
    const payload = buildContextUpdatePayload(baseState);
    expect(payload).toEqual({
      provider: baseState.provider,
      model: baseState.model,
      contextWindow: baseState.contextWindow,
      contextWindowUsed: baseState.contextWindowUsed,
      reasoningEffort: baseState.reasoningEffort,
      reasoningEfforts: baseState.reasoningEfforts,
    });
  });

  test('does not mutate the input state', () => {
    const state = { ...baseState };
    buildContextUpdatePayload(state);
    expect(state.bypassPermissions).toBe(true);
  });
});
