import { ReasoningEffort, Role, type SubAgentPurpose } from '@baby-panda/types';
import { BabyPandaAgent } from '../../agent';
import { buildTools, BASE_TOOL_NAMES } from '../../config/tools';
import { Models } from '../../config/models';
import exploreInstructions from '../../memory/BabyPanda/ExploreSubAgent.md' with { type: 'text' };
import planInstructions from '../../memory/BabyPanda/PlanSubAgent.md' with { type: 'text' };

type Mode = 'async' | 'sync';

interface SubAgentArgs {
  parent: BabyPandaAgent;
  purpose: SubAgentPurpose;
  sessionId: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  mode?: Mode;
}

const PURPOSE_INSTRUCTIONS: Record<SubAgentPurpose, string> = {
  Explore:
    'You are an Explore subagent. Investigate the repository and report precise findings with relevant file paths and evidence. Do not modify files or external state.',
  Plan: 'You are a Plan subagent. Analyze the repository and produce a practical, ordered implementation plan grounded in the existing code. Do not modify files or external state.',
  General:
    'You are a General subagent. Complete the scoped task using the tools available to you, verify the result, and report a clear summary of what you did and found.',
};

const READ_ONLY_TOOLS = new Set<string>([
  'read',
  'grep',
  'glob',
  'list',
  'list_notes',
  'read_notes',
  'readSkill',
  'web_search',
  'get_web_page',
  'view_image',
]);

/*
Design Decisions
    Do subaget persist context window (are they reuseable) ?
        Sync subagent => use and throw
        Async subagent => reuseable , notification , constant chatting ,
        persists chat history , a new session ,
        openable by user but no chatting allowed.
*/

export class BabyPandaSubAgent extends BabyPandaAgent {
  readonly parent: BabyPandaAgent;
  private readonly purpose: SubAgentPurpose;
  private readonly allowedToolNames: ReadonlySet<string>;

  constructor({ parent, purpose, sessionId, model, reasoningEffort }: SubAgentArgs) {
    super({ url: parent.client.url, apikey: parent.client.apikey }, sessionId);
    this.parent = parent;
    this.reasoningEffort = reasoningEffort;
    this.purpose = purpose;
    this.model = model;
    // The base constructor sized the context window for the default model.
    // A subagent runs on its own model, so the window has to come from that
    // model's catalogue entry -- otherwise compaction triggers against the
    // wrong limit and the reported context window is wrong too.
    this.contextWindow = Models.Nvidia.models[model]?.contextLength ?? this.contextWindow;
    if (purpose == 'Explore' || purpose == 'Plan') {
      this.systemInstructions = {
        role: Role.system,
        content: purpose == 'Explore' ? exploreInstructions : planInstructions,
      };
    }
    this.allowedToolNames =
      purpose === 'General'
        ? new Set<string>(BASE_TOOL_NAMES.filter((name) => name !== 'sub_agent'))
        : READ_ONLY_TOOLS;
    this.requestTools = buildTools(false, this.modelSupportsImages()).filter((tool) =>
      this.allowedToolNames.has(tool.function.name),
    );
  }

  /**
   * A subagent starts with an isolated context. It deliberately does not
   * load the parent's conversation history: the parent must provide all
   * necessary context in the subagent prompt.
   */
  override async init(): Promise<void> {
    this.messages = [
      this.systemInstructions,
      { role: Role.system, content: PURPOSE_INSTRUCTIONS[this.purpose] },
    ];
  }

  /**
   * The base agent refreshes the advertised tools on every turn so a newly
   * saved web credential takes effect. Reapply the subagent's restrictions
   * afterwards and never expose sub_agent recursively.
   */
  protected override async refreshWebTools(): Promise<boolean> {
    const configured = await super.refreshWebTools();
    this.requestTools = this.requestTools.filter((tool) =>
      this.allowedToolNames.has(tool.function.name),
    );
    return configured;
  }
}
