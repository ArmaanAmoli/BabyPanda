import type { DocPage } from '../types';

const page: DocPage = {
  slug: 'tools',
  group: 'Concepts',
  category: 'Concepts',
  title: 'Tools',
  subtitle: 'What the agent can do to your machine, and how each call is shown to you.',
  blocks: [
    {
      kind: 'p',
      text: 'Every capability the model has is a tool. The agent executes tools in-process through a single executor (`packages/agent/tools/executor.ts`) — there is no separate server or transport. The model sees a tool list built by the agent on every request, and tool calls are dispatched to native in-process implementations with per-call argument validation.',
    },
    { kind: 'heading', level: 2, text: 'How tools are wired' },
    {
      kind: 'code',
      lang: 'ts',
      title: 'packages/agent/tools/executor.ts',
      code: 'async executeTool(calls: AgentToolCall[]): Promise<void> {\n  for (const rawcall of calls) {\n    const call = {\n      id: rawcall.id,\n      name: rawcall.function.name,\n      arguments: JSON.parse(rawcall.function.arguments),\n    };\n    const result = await this.invokeNativeTool(call.name, args);\n    await this.onToolResult(result); // persist, emit, notify the CLI\n  }\n}',
    },
    {
      kind: 'p',
      text: 'Arguments are validated against each tool’s schema before anything runs; a bad call becomes a tool error the model can read and correct. The tool list sent with a request is rebuilt every turn, so a key saved mid-session takes effect on the next one. Write and edit calls capture a before-snapshot, `shell` asks for permission first, and `view_image` and `sub_agent` are handled specially, but every call flows through the same executor.',
    },
    { kind: 'heading', level: 2, text: 'The tool list' },
    {
      kind: 'table',
      head: ['Tool', 'What it does'],
      rows: [
        ['`read`', 'Read a file, with an optional line offset and limit'],
        ['`grep`', 'Ripgrep-backed recursive content search returning `path:line:match` rows'],
        ['`glob`', 'Find files matching a glob pattern'],
        ['`list`', 'List the entries of a folder'],
        ['`write`', 'Create or overwrite a file'],
        ['`edit`', 'Replace an exact string in an existing file'],
        ['`mkdir`', 'Create a folder'],
        ['`delete`', 'Delete a file or directory'],
        ['`shell`', 'Execute a shell command in the current project'],
        ['`kill_shell`', 'Stop a background shell started with `isAsync: true`'],
        ['`web_search`', 'Search the web and return relevant links'],
        ['`get_web_page`', 'Fetch the content of one or more web pages'],
        ['`add_content_to_memory`', 'Append a durable fact to project memory'],
        [
          '`write_notes` / `list_notes` / `read_notes` / `edit_notes` / `delete_notes`',
          'Task-scoped notes for the project',
        ],
        ['`readSkill` / `addSkill`', 'Read a skill’s instructions, or create a new one'],
      ],
    },
    {
      kind: 'p',
      text: 'The two web tools are opt-in. They are only offered to the model when an Exa key is configured, and when it is not, a system message says so explicitly — an unconfigured install never advertises a tool that cannot run, and the model is told why so it does not invent a workaround.',
    },
    {
      kind: 'p',
      text: 'A `shell` call with `isAsync: true` returns straight away with a process id and the path of the log file the command writes its output to, instead of waiting for the command to finish. The agent keeps the function that stops the process in a map keyed by that id, so the model can only stop a command it started, by handing the id back to the `kill_shell` tool. A background command has no timeout: it runs until it finishes or until `kill_shell` stops it.',
    },
    {
      kind: 'p',
      text: 'The same id works in the other direction: a `shell` call that carries a `processId` writes its command to the stdin of that running background process instead of starting a new one. Leave `processId` out to start a new command. Start the background command as `bash` to get a shell that reads the commands sent to it, and read the log file for what it answers.',
    },
    {
      kind: 'p',
      text: 'Connected MCP servers add their own tools to the list dynamically, named `mcp__<server>__<tool>` (for example `mcp__playwright__browser_navigate`). They are rebuilt on every turn, so connecting, disconnecting or removing a server is reflected on the next request; there is no separate permission prompt for them beyond the `/mcp` menu actions themselves.',
    },
    { kind: 'heading', level: 2, text: 'Permissions' },
    {
      kind: 'p',
      text: 'Shell commands do not run until you allow them. The agent emits a permission event carrying the command, the server forwards it to the terminal, and the terminal asks. The agent parks a waiter keyed by the tool-call id and resumes when the decision arrives. Other tools run without prompting.',
    },
    {
      kind: 'table',
      head: ['Decision', 'Effect'],
      rows: [
        ['Allow', 'Runs this call only'],
        ['Always Allow', 'Runs this and every later `shell` call in the session'],
        ['Don\u2019t Allow', 'The call is refused and the reason goes back to the model'],
      ],
    },
    {
      kind: 'p',
      text: 'The "always allow" flag is deliberately not persisted: it lives on the agent instance, so closing the session resets it.',
    },
    { kind: 'heading', level: 2, text: 'How tool calls render' },
    {
      kind: 'p',
      text: 'Each call is a bullet: a status-coloured dot, the verb, and a dim target. A `write` or `edit` call shows its unified diff straight away; clicking the bullet — or pressing `Space` on a focused one — collapses it again. For `shell` and every other call, the same click expands the detail: the command for `shell`, and the raw result otherwise.',
    },
    {
      kind: 'code',
      lang: 'text',
      code: "■ 2 tools\n  ● read   packages/agent/config/tools.ts\n  ● edit   packages/web/src/content.ts\n       - { label: 'GitHub', href: '…' }\n       + { label: 'Docs', href: '/BabyPanda/docs/' }",
    },
    {
      kind: 'p',
      text: 'A batch of calls in one assistant message folds into a single `■ N tools` root, so a long run stays scannable. Results are persisted as `tool` messages keyed by `tool_call_id`, which is what lets the provider stitch them back onto the calls that produced them.',
    },
    {
      kind: 'callout',
      variant: 'note',
      title: 'Exit codes',
      text: 'For `grep` (backed by ripgrep), exit code 1 only means "no matches"; exit code 2 means ripgrep itself failed, and that is surfaced as a tool error rather than an empty result. Output is capped at 50 KB; when the cap is hit the full output is written to `os.tmpdir()/babypanda/tool/grep-<timestamp>-<id>.txt` and the reply says so. Spill files older than 24 h are deleted opportunistically the next time a spill happens.',
    },
  ],
};

export default page;
