import { z } from 'zod';
import { ReasoningEffort } from '@baby-panda/types';

export enum ProvidersEnum {
  Nvidia = 'Nvidia',
}

const ProvidersEnumSchema = z.enum(ProvidersEnum);

/**
 * How a message's `content` has to be shaped in the request body.
 *
 * - `string`: the plain OpenAI string every model here accepts.
 * - `parts`: the multimodal parts array (`[{ type: 'text', text }]`) that
 *   moonshotai/kimi-k3.1-pro documents for user messages.
 */
// export enum ContentFormat {
//   string = 'string',
//   parts = 'parts',
// }

/**
 * Per-model request settings.
 *
 * `maxTokens` is the value sent as `max_tokens`, and it is a ceiling for
 * reasoning + answer + tool calls combined: every model here counts its
 * reasoning trace against that budget, so a cap sized only for the visible
 * answer truncates the model mid-thought and returns `finish_reason: length`
 * with an empty `content`.
 *
 * `temperature` and `topP` are optional overrides of `DEFAULT_TEMPERATURE` and
 * `DEFAULT_TOP_P`. A model states them only when its own documented value
 * differs from that pair.
 */
const ModelSettingSchema = z.object({
  /**
   * Deliberately required with no default: a model that does not declare its
   * own budget must fail validation instead of silently falling back to one
   * global cap, which is how every model here ended up hard-capped at 8192.
   */
  maxTokens: z.number().int().positive(),
  /** Sampling temperature, when the endpoint accepts one. */
  temperature: z.number().optional(),
  /** Nucleus sampling mass, when the endpoint accepts one. */
  topP: z.number().optional(),
});

export type ModelSetting = z.infer<typeof ModelSettingSchema>;

/**
 * Sampling values used for a model whose `setting` does not override them.
 *
 * These are the defaults most of these endpoints publish themselves, so only
 * the models that document something else (the Nemotron family and MiniMax,
 * which all sample at 1.0 / 0.95) carry an explicit pair.
 */
export const DEFAULT_TEMPERATURE = 0.5;
export const DEFAULT_TOP_P = 1;

const ModelDetailSchema = z.object({
  contextLength: z.number(),
  /** Per-model output budget and sampling overrides. */
  setting: ModelSettingSchema,
  reasoningEfforts: z.array(z.enum(ReasoningEffort)),
  /**
   * Whether the endpoint accepts the OpenAI fields this client would otherwise
   * always send: `temperature`, `top_p`, `frequency_penalty`,
   * `presence_penalty` and `tool_choice`. NVIDIA's kimi-k3.1-pro schema sets
   * `additionalProperties: false` and fixes temperature at 0.95 server-side, so
   * those fields are omitted for it instead of failing the whole request.
   */
  supportsOpenAiExtensions: z.boolean().default(true),
  multimodal: z.boolean().default(false),
  /**
   * Maximum number of image content parts NVIDIA accepts across an entire
   * request, including images carried by previous messages. 4 is a
   * conservative floor, not a documented NVIDIA limit; models whose
   * documentation records a larger count override it.
   */
  maxImages: z.number().int().positive().default(4),
});

export type ModelDetails = z.infer<typeof ModelDetailSchema>;

const ProviderDetailsSchema = z.object({
  url: z.string(),
  models: z.record(z.string(), ModelDetailSchema),
});

export const ModelsSchema = z.record(ProvidersEnumSchema, ProviderDetailsSchema);

/**
 * Efforts offered on a model whose own enum has not been pinned down yet.
 *
 * Deliberately an explicit list rather than `Object.values(ReasoningEffort)`:
 * the accepted vocabulary is per-model on NVIDIA NIM (Nemotron answers `max`
 * with a 400), so a new effort must be opted into per model instead of
 * appearing everywhere the moment it is added to the enum.
 */
const DEFAULT_EFFORTS = [
  ReasoningEffort.none,
  ReasoningEffort.low,
  ReasoningEffort.medium,
  ReasoningEffort.high,
];

// Input rather than output type: the two new model fields carry defaults, so a
// model entry may omit them and still satisfy the schema.
type ModelsType = z.input<typeof ModelsSchema>;

/**
 * The models sub-agents can run on. The parent agent picks one per sub_agent
 * tool call, and each model carries its own accepted reasoning efforts.
 */
export const SUBAGENT_MODELS = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'thinkingmachines/inkling-2-mini',
  'thinkingmachines/inkling-2-small',
  'qwen/qwen4-35b-a3b',
] as const;

/**
 * Default sub-agent model, used when a caller does not specify one.
 */
export const SUBAGENT_MODEL = SUBAGENT_MODELS[0];

export const Models: ModelsType = {
  Nvidia: {
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    models: {
      'z-ai/glm-5.3-flash': {
        contextLength: 1_000_000,
        // NVIDIA's schema gives `max_tokens` a minimum of 1 and publishes no
        // maximum (its own default is 1024, and reasoning tokens count toward
        // the budget), so 32768 is a chosen budget rather than a documented
        // ceiling. Third-party catalogues record a 128K upstream generation
        // cap, but NVIDIA does not publish it, so it is not treated as a
        // contract here.
        setting: { maxTokens: 32_768 },
        // NVIDIA documents `low | high | max`; the endpoint also accepts
        // `none`/`minimal`/`medium`/`xhigh` but runs them at `max`.
        reasoningEfforts: [ReasoningEffort.low, ReasoningEffort.high, ReasoningEffort.max],
        multimodal: true,
        // NVIDIA documents up to 8 images per request for this endpoint.
        maxImages: 8,
      },
      'stepfun-ai/step-5-preview': {
        contextLength: 1_000_000,
        // The schema allows up to 1,048,576 -- the entire context window --
        // while also stating that prompt plus output must fit inside it, so
        // the documented maximum cannot be used as an output budget. 65536
        // leaves 983,040 tokens for the prompt.
        setting: { maxTokens: 65_536 },
        reasoningEfforts: [ReasoningEffort.low, ReasoningEffort.medium, ReasoningEffort.high],
        multimodal: true,
        // NVIDIA documents at most eight images per request for this model.
        maxImages: 8,
      },

      'nvidia/nemotron-3-ultra-550b-a55b': {
        contextLength: 1_000_000,
        // Documented maximum (the endpoint default is 16384). Its own
        // sampling defaults are temperature 1 and top_p 0.95, not the 0.5/1
        // pair the client used to send to every model.
        setting: { maxTokens: 32_768, temperature: 1, topP: 0.95 },
        reasoningEfforts: [ReasoningEffort.none, ReasoningEffort.medium, ReasoningEffort.high],
      },

      'nvidia/nemotron-3.5-lightning-30b-a3b': {
        contextLength: 1000000,
        // Documented maximum (the endpoint default is 16384). This endpoint
        // exposes `reasoning_budget` (default 16384, range -1..32768) rather
        // than `reasoning_effort`; it is not sent yet because nothing maps an
        // effort onto it.
        setting: { maxTokens: 32_768, temperature: 1, topP: 0.95 },
        // Unverified on purpose: this endpoint's schema documents no
        // `reasoning_effort` field at all (it exposes `reasoning_budget` and
        // `chat_template_kwargs.enable_thinking` instead), so no list here is
        // correct. It also has no `tools` field and no `tool` role, so the
        // agent cannot drive it until the client stops sending those.
        reasoningEfforts: DEFAULT_EFFORTS,
      },
      'nvidia/nemotron-3.5-super-vl-120b-a12b': {
        contextLength: 262000,
        // Documented maximum: the hosted function caps completion budgets at
        // 131072 and silently clamps anything larger. 65536 is the largest
        // round budget inside that cap that still leaves 196,608 tokens of
        // the 262,144-token window for the prompt. Sampling defaults are
        // temperature 1 and top_p 0.95.
        setting: { maxTokens: 65_536, temperature: 1, topP: 0.95 },
        // Taken from the endpoint's OpenAPI enum. Its get-started prose
        // instead says `low | medium | high`, which conflicts; the schema is
        // the contract our request is validated against.
        reasoningEfforts: [ReasoningEffort.none, ReasoningEffort.low, ReasoningEffort.high],
        multimodal: true,
        // NVIDIA's hosted API reference publishes no per-request image count
        // for this model (its own NIM docs batch up to 32 page images for
        // multi-document use); 8 is an internal conservative cap.
        maxImages: 8,
      },
      'minimaxai/minimax-m3.1-flash': {
        contextLength: 262000,
        // NVIDIA's schema publishes no minimum or maximum for `max_tokens`
        // (its default is 16384), so 32768 is a chosen budget. The model
        // card's recommended sampling pair is temperature 1.0 / top_p 0.95.
        setting: { maxTokens: 32_768, temperature: 1, topP: 0.95 },
        // MiniMax documents `low | medium | high | xhigh | max` and rejects
        // `none` with a 400, so `none` must not be offered here.
        reasoningEfforts: [
          ReasoningEffort.low,
          ReasoningEffort.medium,
          ReasoningEffort.high,
          ReasoningEffort.xhigh,
          ReasoningEffort.max,
        ],
        multimodal: true,
        // NVIDIA documents up to 8 images per request for this model.
        maxImages: 8,
      },
      'moonshotai/kimi-k3.1-pro': {
        contextLength: 1_000_000,
        // Documented maximum (the endpoint default is 16384): the schema
        // bounds `max_tokens` at 65536, which leaves 983,040 tokens of the
        // 1,048,576-token window for the prompt. The single global 8192 cap
        // used a sixteenth of what this endpoint allows.
        setting: { maxTokens: 65_536 },
        // NVIDIA documents `low | high | max` for this model; `none` and
        // `medium` are outside its enum and would be rejected.
        reasoningEfforts: [ReasoningEffort.low, ReasoningEffort.high, ReasoningEffort.max],
        supportsOpenAiExtensions: false,
        multimodal: true,
        // NVIDIA documents no per-request image count for this model (upstream
        // Moonshot limits the request body to 100 MB instead); 8 is an
        // internal conservative cap aligned with the other NVIDIA models.
        maxImages: 8,
      },
      'qwen/qwen4-35b-a3b': {
        contextLength: 1_000_000,
        // The schema allows up to 1048576 -- the entire context window -- but
        // also states that input plus generated tokens must fit inside it, so
        // the documented maximum cannot be used as an output budget. 65536
        // leaves 983,040 tokens for the prompt.
        setting: { maxTokens: 65_536 },
        // Verified against the endpoint: `none` (thinking off, no
        // reasoning_content returned), `low`, `high` and `xhigh` are accepted;
        // `medium`, `minimal` and `max` are rejected with a 400.
        reasoningEfforts: [
          ReasoningEffort.none,
          ReasoningEffort.low,
          ReasoningEffort.high,
          ReasoningEffort.xhigh,
        ],
        multimodal: true,
        // No per-request image count is documented by NVIDIA; 4 is an
        // internal conservative default, not a documented NVIDIA limit.
        maxImages: 4,
      },
      'thinkingmachines/inkling-2-mini': {
        contextLength: 1_000_000,
        // The schema publishes no maximum and defaults max_tokens to 1024,
        // which is too small for a coding agent once reasoning tokens count
        // against the budget. 16384 is therefore a chosen budget. NVIDIA's
        // sampling defaults are temperature 1 / top_p 1.
        setting: { maxTokens: 16_384, temperature: 1 },
        reasoningEfforts: [
          ReasoningEffort.none,
          ReasoningEffort.minimal,
          ReasoningEffort.low,
          ReasoningEffort.medium,
          ReasoningEffort.high,
          ReasoningEffort.xhigh,
          ReasoningEffort.max,
        ],
        multimodal: true,
        // NVIDIA documents at most four image content parts across the
        // entire request, including previous messages; repeated images count
        // separately.
        maxImages: 4,
      },
      'thinkingmachines/inkling-2-small': {
        contextLength: 1_000_000,
        // The schema caps `max_tokens` at 131072 but defaults it to 1024, and
        // reasoning tokens count toward the budget, so the 1024 default
        // truncates a coding agent mid-thought; 16384 is a chosen budget
        // inside the documented ceiling. NVIDIA's sampling defaults are
        // temperature 1 / top_p 1, so only temperature differs from the shared
        // 0.5/1 pair and only it is stated.
        setting: { maxTokens: 16_384, temperature: 1 },
        // The endpoint's enum is exactly `low | medium | high | xhigh | max`;
        // `none` is outside it and would be rejected with a 400.
        reasoningEfforts: [
          ReasoningEffort.low,
          ReasoningEffort.medium,
          ReasoningEffort.high,
          ReasoningEffort.xhigh,
          ReasoningEffort.max,
        ],
        multimodal: true,
        // NVIDIA documents at most four image content parts across the
        // entire request, including previous messages; repeated images count
        // separately.
        maxImages: 4,
      },
    },
  },
};

export type ProviderModel = keyof (typeof Models)[ProvidersEnum]['models'];

export function getProviderModels(provider: ProvidersEnum) {
  return Object.keys(Models[provider].models);
}
