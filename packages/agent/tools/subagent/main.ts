import { ReasoningEffort, Role, LogType } from '@baby-panda/types';
import type { MessagesArray, SubAgentPurpose } from '@baby-panda/types';
import { BabyPandaAgent } from '../../agent';
import { getSession, getMostRecentCompactionSummary } from '@baby-panda/db';
import { logError } from '@baby-panda/utils';
import { buildTools, BASE_TOOL_NAMES, webTools, viewImageTool } from '../../config/tools';
import { Models } from '../../config/models';
import exploreInstructions from '../../memory/BabyPanda/ExploreSubAgent.md' with { type: 'text' };
import planInstructions from '../../memory/BabyPanda/PlanSubAgent.md' with { type: 'text' };

// type Mode = 'async' | 'sync';

export interface SubAgentArgs {
  url: string;
  apikey: string;
  purpose: SubAgentPurpose;
  /** The parent (orchestrator) session that spawned this subagent. */
  parentSessionId: string;
  /** The subagent's own session. Optional at the API boundary: the worker
   *  resolves it (create a fresh session, or resume an existing one) before
   *  `BabyPandaSubAgent` is constructed. */
  sessionId?: string;
  /** Desired display name; becomes the session name. Unique per parent. */
  subagentName: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  // mode?: Mode;
}

/**
 * Thrown when a model requests a subagent name that is already used by
 * another child of the same parent session. The model is expected to pick a
 * unique `subagentName` and retry; no auto-suffix is applied.
 */
export class DuplicateSubAgentNameError extends Error {
  constructor(public readonly desiredName: string) {
    super(
      `subagent name '${desiredName}' is already used by another subagent of this session; pick a unique subagentName and try again.`,
    );
    this.name = 'DuplicateSubAgentNameError';
  }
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
  // readonly parent: BabyPandaAgent;
  /** The parent (orchestrator) session that spawned this subagent. */
  readonly parentSessionId: string;
  /**
   * Display name of this subagent. Starts as a placeholder from the args and
   * is overwritten from the session row in `init()`, so a resumed subagent
   * keeps its stored (uniquified) name.
   */
  public name = 'subagent';
  private readonly purpose: SubAgentPurpose;
  private readonly allowedToolNames: ReadonlySet<string>;

  constructor({
    url,
    apikey,
    purpose,
    parentSessionId,
    sessionId,
    subagentName,
    model,
    reasoningEffort,
  }: SubAgentArgs) {
    if (sessionId === undefined) {
      throw new Error(
        'SubAgentArgs.sessionId must be resolved by the worker before constructing BabyPandaSubAgent',
      );
    }
    super({ url, apikey }, sessionId);
    this.parentSessionId = parentSessionId;
    this.name = subagentName.trim();
    this.reasoningEffort = reasoningEffort;
    this.purpose = purpose;
    this.model = model;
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

    // this.requestTools = buildTools(false, this.modelSupportsImages()).filter((tool) =>
    //   this.allowedToolNames.has(tool.function.name),
    // );
  }

  override async init(): Promise<void> {
    this.messages = [
      this.systemInstructions,
      { role: Role.system, content: PURPOSE_INSTRUCTIONS[this.purpose] },
    ];

    // Rehydrate persisted history so a resumed subagent continues from its
    // previous state instead of starting from only the system instructions.
    // Mirrors BabyPandaAgent.createContext() but prepends the subagent's own
    // system instructions instead of the full base preamble.
    let summary: Awaited<ReturnType<typeof getMostRecentCompactionSummary>> | undefined = undefined;
    try {
      summary = await getMostRecentCompactionSummary(this.sessionId);
    } catch (err) {
      logError(
        LogType.agent,
        this.projectDirectoryName,
        this.sessionId,
        'failed to load compaction summary',
        err,
      );
    }

    const messageHistory: MessagesArray = [];
    if (summary) {
      messageHistory.push(JSON.parse(summary.content));
      messageHistory.push(...(await this.getMessageHistory(summary.sequence + 1)));
    } else {
      messageHistory.push(...(await this.getMessageHistory()));
    }
    this.messages.push(...messageHistory);

    const [session] = await getSession(this.sessionId);
    this.nextSequence = session?.messagesCount ?? 0;
    // The stored name wins: it carries the unique name resolved at creation
    // time (a resume keeps its original stored name).
    if (session?.name) {
      this.name = session.name;
    }

    await this.refreshWebTools();
  }

  /**
   * The base agent refreshes the advertised tools on every turn so a newly
   * saved web credential takes effect. Reapply the subagent's restrictions
   * afterwards and never expose sub_agent recursively.
   */
  protected override async refreshWebTools(): Promise<boolean> {
    const configured = await super.refreshWebTools();

    // this.requestTools = this.requestTools.filter((tool) =>
    //   this.allowedToolNames.has(tool.function.name),
    // );
    const alwaysAllowed = new Set([
      ...webTools.map((tool) => tool.function.name),
      viewImageTool.function.name,
    ]);
    this.requestTools = buildTools(configured, this.modelSupportsImages()).filter((tool) => {
      return alwaysAllowed.has(tool.function.name) || this.allowedToolNames.has(tool.function.name);
    });

    return configured;
  }
}
