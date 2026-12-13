import type { DocPage } from '../types';

const page: DocPage = {
  slug: 'providers',
  group: 'Concepts',
  category: 'Concepts',
  title: 'Providers and models',
  subtitle:
    'How a provider is registered, which one is supported, and what a reasoning effort does.',
  blocks: [
    {
      kind: 'callout',
      variant: 'warning',
      title: 'NVIDIA NIM only',
      text: 'Only the NVIDIA NIM provider is wired up at runtime. Other providers are not ready for use, even though provider data is stored in the database — the endpoint and the API key are hard-coded to the NVIDIA integration path.',
    },
    { kind: 'heading', level: 2, text: 'How providers are registered' },
    {
      kind: 'p',
      text: 'A provider is a name, an endpoint URL and an API key. The key is stored in the `api_keys` table of the local database, never in a file and never in the repository. You configure it from the setup prompt when the CLI starts, or later with `/api-key`.',
    },
    {
      kind: 'p',
      text: 'The server exposes the catalogue through `GET /providers`, which merges the static model list in `packages/agent/config/models.ts` with whatever keys are saved, so the CLI can show which providers already have a key.',
    },
    {
      kind: 'code',
      lang: 'ts',
      title: 'packages/agent/config/models.ts',
      code: "export const Models: ModelsType = {\n  Nvidia: {\n    url: 'https://integrate.api.nvidia.com/v1/chat/completions',\n    models: {\n      'z-ai/glm-5.3-flash': {\n        contextLength: 1_000_000,\n        setting: { maxTokens: 32_768 },\n        reasoningEfforts: [ReasoningEffort.low, ReasoningEffort.high, ReasoningEffort.max],\n        multimodal: true,\n      },\n      // …\n    },\n  },\n};",
    },
    {
      kind: 'p',
      text: 'Adding a provider means adding an entry to `Models` and a matching row in `ProvidersEnum`. Nothing else in the agent needs to change: the client reads the endpoint and the model list from that one object.',
    },
    { kind: 'heading', level: 2, text: 'Supported providers' },
    {
      kind: 'table',
      head: ['Provider', 'Endpoint', 'Status'],
      rows: [
        ['`Nvidia`', '`https://integrate.api.nvidia.com/v1/chat/completions`', 'Supported'],
        ['Others', '—', 'Not ready for use'],
      ],
    },
    { kind: 'heading', level: 2, text: 'Models' },
    {
      kind: 'p',
      text: 'Every model entry declares its context length, its own request `setting`, the reasoning efforts it accepts, and whether it is multimodal. The effort list is deliberately explicit rather than derived from the `ReasoningEffort` enum, because the accepted vocabulary is per-model on NVIDIA NIM — Nemotron answers `max` with a 400 — so a new effort has to be opted into per model.',
    },
    {
      kind: 'heading',
      level: 3,
      text: 'Per-model settings',
    },
    {
      kind: 'p',
      text: '`setting.maxTokens` is the value sent as `max_tokens`, and it is required on every entry with no default. Reasoning tokens count against that budget on every model here, so the ceiling has to cover the trace, the answer and the tool calls together — a cap sized only for the visible answer truncates the model mid-thought and returns `finish_reason: "length"` with an empty `content`. `setting.temperature` and `setting.topP` are optional overrides of the shared `0.5` / `1` pair, stated only where a model documents something else.',
    },
    {
      kind: 'table',
      head: [
        'Model',
        'Context',
        'Max tokens',
        'Temperature',
        'Top-p',
        'Reasoning efforts',
        'Multimodal',
      ],
      rows: [
        ['`z-ai/glm-5.3-flash`', '1,000,000', '32,768', '0.5', '1', '`low` `high` `max`', 'Yes'],
        [
          '`stepfun-ai/step-5-preview`',
          '1,000,000',
          '65,536',
          '0.5',
          '1',
          '`low` `medium` `high`',
          'Yes',
        ],
        [
          '`nvidia/nemotron-3-ultra-550b-a55b`',
          '1,000,000',
          '32,768',
          '1',
          '0.95',
          '`none` `medium` `high`',
          'No',
        ],
        [
          '`nvidia/nemotron-3.5-lightning-30b-a3b`',
          '1,000,000',
          '32,768',
          '1',
          '0.95',
          '`none` `low` `medium` `high`',
          'No',
        ],
        [
          '`nvidia/nemotron-3.5-super-vl-120b-a12b`',
          '262,000',
          '65,536',
          '1',
          '0.95',
          '`none` `low` `high`',
          'Yes',
        ],
        [
          '`minimaxai/minimax-m3.1-flash`',
          '262,000',
          '32,768',
          '1',
          '0.95',
          '`low` `medium` `high` `xhigh` `max`',
          'Yes',
        ],
        [
          '`moonshotai/kimi-k3.1-pro`',
          '1,000,000',
          '65,536',
          '0.95 (fixed)',
          '—',
          '`low` `high` `max`',
          'Yes',
        ],
        [
          '`thinkingmachines/inkling-2-small`',
          '1,000,000',
          '16,384',
          '1',
          '1',
          '`low` `medium` `high` `xhigh` `max`',
          'Yes',
        ],
      ],
    },
    {
      kind: 'callout',
      variant: 'note',
      title: 'Two entries carry caveats',
      text: '`nvidia/nemotron-3.5-lightning-30b-a3b` documents no `reasoning_effort` field at all, so its list is a placeholder and the agent cannot drive it until the client stops sending tool fields it has no `tool` role for. `moonshotai/kimi-k3.1-pro` sets `additionalProperties: false` and fixes temperature server-side, so the OpenAI extension fields are omitted for it rather than failing the request.',
    },
    {
      kind: 'callout',
      variant: 'note',
      title: 'Where the budgets come from',
      text: 'Most values are the ceiling NVIDIA publishes for that model: kimi-k3.1-pro caps `max_tokens` at 65,536, Nemotron 3.5 Super VL at 131,072, and Nemotron 3 Ultra / 3.5 Lightning at 32,768. Where a model publishes no maximum — GLM-5.3-Flash and MiniMax-M3.1-Flash — the number is a chosen budget, not a documented limit. Step 5 Preview and Mistral Large 4 publish a maximum equal to their whole context window while also requiring prompt plus output to fit inside it, so their budgets are set well below that to leave room for the prompt. Inkling 2 Small allows up to 131,072 but defaults to 1,024, which is too small for a coding agent once reasoning tokens count against the budget, so its 16,384 is likewise a chosen budget inside the documented ceiling.',
    },
    { kind: 'heading', level: 2, text: 'Reasoning effort' },
    {
      kind: 'p',
      text: '`/efforts` picks how much the model thinks before answering. The portable levels are `none`, `low`, `medium` and `high`; some models also accept `minimal`, `xhigh` and `max`. The choice is stored on the session row, so reopening a session restores it.',
    },
    {
      kind: 'p',
      text: 'The default effort is `none`, which not every model accepts — MiniMax answers it with a 400 — so the agent validates the default against the model’s own list on startup and falls back to the first entry that is accepted.',
    },
    { kind: 'heading', level: 2, text: 'API keys' },
    {
      kind: 'p',
      text: 'Provider keys live in the local database. `/api-key` changes the saved key for the active provider or for Exa; `/web-api-keys` reaches the Exa key directly. A key saved mid-session is pushed over the WebSocket so it takes effect without a restart.',
    },
    {
      kind: 'callout',
      variant: 'warning',
      title: 'Never paste a key',
      text: 'Do not paste provider keys into source code, logs, issues or pull requests. Your keys stay on your machine; use only keys and providers you are permitted to use, and follow their terms.',
    },
  ],
};

export default page;
