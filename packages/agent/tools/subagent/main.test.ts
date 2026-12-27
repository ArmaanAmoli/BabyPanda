import { describe, expect, test } from 'bun:test';
import { BabyPandaSubAgent } from './main';
import { BabyPandaAgent } from '../../agent';
import { ReasoningEffort } from '@/packages/types/src';
import { viewImageTool, webTools } from '../../config/tools';

let agent = new BabyPandaAgent({ url: '', apikey: '' }, '');

describe('Tests for listed toolsed to subagents', () => {
  test('loads web tool when api key is available', async () => {
    const webAndImagesTools = new Set([
      ...webTools.map((tool) => tool.function.name),
      viewImageTool.function.name,
    ]);
    let subAgent = new BabyPandaSubAgent({
      parent: agent,
      purpose: 'Explore',
      sessionId: '',
      model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      reasoningEffort: ReasoningEffort.none,
    });
    await subAgent.init();
    expect(
      subAgent.requestTools.filter((tool) => {
        return webAndImagesTools.has(tool.function.name);
      }).length,
    ).toBe(3);
  });
});
