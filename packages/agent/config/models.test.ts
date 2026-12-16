import { describe, expect, test } from 'bun:test';
import { Models, ModelsSchema, ProvidersEnum, SUBAGENT_MODELS, getProviderModels } from './models';

/** Every model the catalogue offers, with the `max_tokens` budget it declares. */
function budgets(): Record<string, number> {
  const parsed = ModelsSchema.parse(Models);
  return Object.fromEntries(
    Object.entries(parsed[ProvidersEnum.Nvidia].models).map(([model, details]) => [
      model,
      details.setting.maxTokens,
    ]),
  );
}

describe('Models catalogue', () => {
  test('every model carries its own researched max_tokens budget', () => {
    // An exact match on purpose: it pins the researched value per model and
    // fails the moment a model is added without one, or a budget is changed
    // without a note saying why.
    expect(budgets()).toEqual({
      'z-ai/glm-5.3-flash': 32_768,
      'stepfun-ai/step-5-preview': 65_536,
      'nvidia/nemotron-3-ultra-550b-a55b': 32_768,
      'nvidia/nemotron-3.5-lightning-30b-a3b': 32_768,
      'nvidia/nemotron-3.5-super-vl-120b-a12b': 65_536,
      'minimaxai/minimax-m3.1-flash': 32_768,
      'moonshotai/kimi-k3.1-pro': 65_536,
      'qwen/qwen4-35b-a3b': 65_536,
      'thinkingmachines/inkling-2-mini': 16_384,
      'thinkingmachines/inkling-2-small': 16_384,
    });
  });

  test('no budget is held back by the old global 8192 cap', () => {
    for (const [model, maxTokens] of Object.entries(budgets())) {
      expect(maxTokens).toBeGreaterThan(8192);
      // A budget must also leave room for the prompt inside the context
      // window: reasoning, the answer and the tool calls all draw on it.
      const details = ModelsSchema.parse(Models)[ProvidersEnum.Nvidia].models[model];
      expect(maxTokens).toBeLessThan(details!.contextLength);
    }
  });

  test('a model entry that omits its setting fails validation', () => {
    // The whole point of the field: no silent fallback to one shared cap.
    const broken = {
      Nvidia: {
        url: 'https://integrate.api.nvidia.com/v1/chat/completions',
        models: { 'some/model': { contextLength: 1_000, reasoningEfforts: [] } },
      },
    };
    expect(() => ModelsSchema.parse(broken)).toThrow();
  });

  test('retired models are no longer offered', () => {
    const models = getProviderModels(ProvidersEnum.Nvidia);
    expect(models).not.toContain('meta/muse-glimmer-30b');
    expect(models).not.toContain('mistralai/mistral-large-4-1t-a52b');
  });

  test('every sub-agent model exists in the catalogue with its own efforts', () => {
    // The sub_agent tool advertises these ids as its model enum, so one that
    // is missing from the catalogue would fail only when a run picks it.
    const parsed = ModelsSchema.parse(Models);
    for (const model of SUBAGENT_MODELS) {
      const details = parsed[ProvidersEnum.Nvidia].models[model];
      expect(details).toBeDefined();
      expect(details!.reasoningEfforts.length).toBeGreaterThan(0);
    }
  });

  test('every multimodal model declares a positive integer maxImages', () => {
    const parsed = ModelsSchema.parse(Models);
    for (const details of Object.values(parsed[ProvidersEnum.Nvidia].models)) {
      if (!details.multimodal) continue;
      expect(Number.isInteger(details.maxImages)).toBe(true);
      expect(details.maxImages).toBeGreaterThan(0);
    }
  });

  test('image budgets are pinned per model', () => {
    // Documented by NVIDIA: inkling-2-mini/small at 4, minimax / step-5-preview
    // / glm-5.3-flash at 8. Internal conservative caps elsewhere: qwen at 4,
    // kimi-k3.1-pro and nemotron-3.5-super-vl at 8.
    const parsed = ModelsSchema.parse(Models);
    const models = parsed[ProvidersEnum.Nvidia].models;
    expect(models['thinkingmachines/inkling-2-mini']!.maxImages).toBe(4);
    expect(models['thinkingmachines/inkling-2-small']!.maxImages).toBe(4);
    expect(models['minimaxai/minimax-m3.1-flash']!.maxImages).toBe(8);
    expect(models['stepfun-ai/step-5-preview']!.maxImages).toBe(8);
    expect(models['z-ai/glm-5.3-flash']!.maxImages).toBe(8);
    expect(models['moonshotai/kimi-k3.1-pro']!.maxImages).toBe(8);
    expect(models['qwen/qwen4-35b-a3b']!.maxImages).toBe(4);
    expect(models['nvidia/nemotron-3.5-super-vl-120b-a12b']!.maxImages).toBe(8);
  });
});
