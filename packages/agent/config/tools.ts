import { z } from 'zod';
import {
  ReasoningEffort,
  SubAgentPurposeSchema,
  ToolNameSchema,
  type ToolName,
} from '@baby-panda/types';
import { SUBAGENT_MODELS } from './models';

export interface ModelTool {
  type: 'function';
  function: {
    name: ToolName;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}

// export interface AgentToolCallUncertain {
//   index: number;
//   id?: string;
//   type?: 'function';
//   function?: {
//     name?: string;
//     arguments?: string;
//   };
// }

export const AgentToolCallSchemaUncertain = z.object({
  index: z.number(),
  id: z.string().optional(),
  type: z.literal('function').optional(),
  function: z
    .object({
      name: z.string().optional(),
      arguments: z.string().optional(),
    })
    .optional(),
});

export type AgentToolCallUncertain = z.infer<typeof AgentToolCallSchemaUncertain>;

export const AgentToolCallSchema = z.object({
  index: z.number(),
  id: z.string(),
  type: z.literal('function'),
  function: z.object({
    name: ToolNameSchema,
    arguments: z.string(),
  }),
});

export type AgentToolCall = z.infer<typeof AgentToolCallSchema>;

/**
 * Tools that need a web credential (Exa today). They are only offered to the
 * model when a `web`-type key is configured, so an unconfigured install never
 * advertises a tool that cannot run.
 */
export const webTools: ModelTool[] = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web and return relevant links.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_web_page',
      description: 'Fetch content from one or more web pages.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'array', items: { type: 'string' } } },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
];

/**
 * The `view_image` tool: read an image file off disk so the model can see
 * it. Only offered to multimodal models — a text-only model cannot see the
 * image, so advertising the tool would only produce useless calls.
 */
export const viewImageTool: ModelTool = {
  type: 'function',
  function: {
    name: 'view_image',
    description:
      'View an image file from disk. The image is attached to the conversation for you to see. Path may be absolute or relative to the working directory.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Location of the image file.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
};

/**
 * The tool list for one request: everything, plus the image tool only for
 * multimodal models, plus web tools only when configured.
 */
export function buildTools(webToolsConfigured: boolean, canViewImages: boolean): ModelTool[] {
  return [
    ...baseTools,
    ...(canViewImages ? [viewImageTool] : []),
    ...(webToolsConfigured ? webTools : []),
  ];
}

// export interface AgentToolCallMessage {
//   role: 'assistant';
//   content: string | null;
//   tool_calls: AgentToolCall[];
// }

// export interface AgentToolCallResponse {
//   message: AgentToolCallMessage;
// }

export const baseTools: ModelTool[] = [
  {
    type: 'function',
    function: {
      name: 'shell',
      description: 'Execute a shell command in the current project.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', minLength: 1 },
          timeout: {
            type: 'integer',
            minimum: 1,
            maximum: 600000,
            // No `default` here on purpose. The provider copies a JSON Schema
            // default into the arguments of every call, and a timeout that
            // reaches a background command stops it after two minutes — the
            // opposite of what a background command is for. The default
            // belongs to the schema the executor validates against.
            description:
              'Maximum time a foreground command may run, in milliseconds. Leave it out for the default of 120 seconds. A background command (isAsync: true) runs until it finishes or is stopped with kill_shell; this timeout does not apply to it.',
          },
          isAsync: {
            type: 'boolean',
            default: false,
            description:
              'Run the command in the background. When true the call returns immediately with a process id and the path of the log file the output is written to: read that file for the output, and pass the process id to kill_shell to stop the command. When false the call waits for the command to finish and returns its output.',
          },
          processId: {
            type: 'string',
            minLength: 1,
            description:
              'The process id of a background shell that is already running, exactly as an earlier shell call returned it. Leave this out to start a new command. Set it to write the command to that running process instead of starting a new one; isAsync is ignored then.',
          },
          name: {
            type: 'string',
            maxLength: 40,
            description:
              'Short human-readable name for a background process, shown in the /background-process list so the user can tell processes apart (for example "dev-server", "build", "test-runner"). Only background spawns (isAsync: true) use it; a name on any other shell call is ignored.',
          },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kill_shell',
      description:
        'Kill a background shell process started with isAsync=true. Pass the process id exactly as the shell call returned it.',
      parameters: {
        type: 'object',
        properties: {
          processId: {
            type: 'string',
            minLength: 1,
            description: 'The process id returned by the asynchronous shell call.',
          },
        },
        required: ['processId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read',
      description: 'Read content of a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Location of the file.' },
          offset: { type: 'number', description: 'Starting line number.' },
          limit: { type: 'number', description: 'Number of lines to read.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description:
        'Search file contents using ripgrep and return path:line:match lines. Recursively searches directories; .git is always skipped and .gitignore/.ignore files are respected inside git repositories (like rg itself). If the output exceeds 50 KB it is capped and the full output is written to a temp file whose path is included in the reply, which you can inspect with the read or grep tools.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            minLength: 1,
            description: 'Regular expression or literal text to match in file contents.',
          },
          path: {
            type: 'string',
            description: 'File or directory to search. Defaults to the current working directory.',
          },
          include: {
            type: 'string',
            description: 'Glob pattern to filter files (for example, "*.js" or "*.{ts,tsx}")',
          },
          literal: {
            type: 'boolean',
            description:
              'Treat `pattern` as exact text instead of a regular expression (default: false).',
          },
          caseSensitive: {
            type: 'boolean',
            description: 'Use case-sensitive matching (default: true).',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            description: 'Maximum number of matching lines to return (default: 100).',
          },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit',
      description: 'Replace text in an existing file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_str: { type: 'string' },
          new_str: { type: 'string' },
        },
        required: ['path', 'old_str', 'new_str'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'glob',
      description: 'Find files matching a glob pattern.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          ignorePatterns: { type: 'array', items: { type: 'string' } },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete',
      description: 'Delete a file or directory.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          options: {
            type: 'object',
            properties: {
              force: { type: 'boolean', default: false },
              maxRetries: { type: 'number', default: 0 },
              recursive: { type: 'boolean', default: false },
              retryDelay: { type: 'number', default: 100 },
            },
            additionalProperties: false,
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list',
      description: 'List files in a folder.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write',
      description: 'Create or overwrite a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mkdir',
      description: 'Create a folder.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_content_to_memory',
      description: 'Add durable project information to memory.',
      parameters: {
        type: 'object',
        properties: { content: { type: 'string' } },
        required: ['content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_notes',
      description: 'Create or overwrite a project notes file.',
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string' },
          content: { type: 'string', default: '' },
        },
        required: ['fileName'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description: 'List project notes files.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_notes',
      description: 'Read a project notes file.',
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string' },
          offset: { type: 'number' },
          limit: { type: 'number' },
        },
        required: ['fileName', 'offset', 'limit'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_notes',
      description: 'Replace text in a project notes file.',
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string' },
          old_str: { type: 'string' },
          new_str: { type: 'string' },
        },
        required: ['fileName', 'old_str', 'new_str'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_notes',
      description: 'Delete a project notes file.',
      parameters: {
        type: 'object',
        properties: {
          fileName: { type: 'string' },
        },
        required: ['fileName'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'readSkill',
      description:
        'Read the SKILL.md instructions of a skill, so they can be followed for the current task.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Skill name, exactly as listed in the system instructions.',
          },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'addSkill',
      description:
        'Create a new skill when the user asks for one. Writes <name>/SKILL.md under ~/.babypanda/skills (global) or <cwd>/.babypanda/skills (project).',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description:
              'Skill name and folder name: lowercase letters, digits and single hyphens only (e.g. "code-review").',
          },
          description: {
            type: 'string',
            description: 'One-line description of when the skill applies.',
          },
          content: {
            type: 'string',
            description: 'Markdown instructions body of the SKILL.md file.',
          },
          isGlobal: {
            type: 'boolean',
            default: false,
            description:
              'True to write the skill globally (~/.babypanda/skills, available in every project); false for the current project only (<cwd>/.babypanda/skills).',
          },
          disableModelInvocation: {
            type: 'boolean',
            default: false,
            description:
              'True to make the skill user-only: hidden from the agent and readSkill, activatable only via /<name> in the CLI.',
          },
        },
        required: ['name', 'description', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'sub_agent',
      description:
        'Spawn a specialized subagent to independently handle a scoped task in the background; results are delivered asynchronously. Use Explore for read-only codebase investigation, Plan for designing an implementation approach, and General for tasks that may require broader tools.',
      parameters: {
        type: 'object',
        properties: {
          subagentName: {
            type: 'string',
            description:
              'Short name for this subagent (a few words, e.g. "auth-map" or "db-review"). Shown to the user while the subagent runs and used to identify it in the interface.',
          },
          prompt: {
            type: 'string',
            description:
              'Complete instructions for the subagent. Include the objective, relevant context and file paths, constraints, and the exact output expected. The subagent cannot ask follow-up questions, so provide all information it needs.',
          },
          purpose: {
            type: 'string',
            enum: SubAgentPurposeSchema.options,
            description:
              'The subagent specialization. Explore investigates and reports findings without modifying files; Plan develops a practical implementation plan; General handles broader tasks that may require the full toolset.',
          },
          model: {
            type: 'string',
            enum: SUBAGENT_MODELS,
            description:
              'The model the subagent runs on. Each model accepts its own reasoning efforts: ' +
              'Nemotron Super VL120 accepts none | low | high; Inkling-2 Mini accepts none | minimal | low | medium | high | xhigh | max; ' +
              'Inkling-2 Small accepts low | medium | high | xhigh | max; ' +
              'Qwen4-35B-A3B accepts none | low | high | xhigh. Choose the model first, then pick a reasoning effort from that model’s list.',
          },
          reasoningEffort: {
            type: 'string',
            description:
              'Reasoning effort for the subagent run. Each model accepts its own efforts: ' +
              'Nemotron Super VL120: none | low | high. ' +
              'Inkling-2 Mini: none | minimal | low | medium | high | xhigh | max. ' +
              'Inkling-2 Small: low | medium | high | xhigh | max. ' +
              'Qwen4-35B-A3B: none | low | high | xhigh. ' +
              'Choose an effort that the selected model accepts; it is validated at runtime.',
          },
        },
        required: ['subagentName', 'prompt', 'purpose', 'model', 'reasoningEffort'],
        additionalProperties: false,
      },
    },
  },
];

/**
 * Names of the built-in tools, derived from the single source of truth above
 * so the two can never drift apart.
 */
export const BASE_TOOL_NAMES: string[] = baseTools.map((tool) => tool.function.name);
