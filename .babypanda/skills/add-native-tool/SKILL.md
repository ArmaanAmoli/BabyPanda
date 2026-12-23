---
name: 'add-native-tool'
description: 'Use when adding a new native tool to the BabyPanda agent — a new capability the model can call (e.g., a filesystem, web, or utility tool). Covers the Zod schema, tool registration in baseTools, executor dispatch, implementation, permissions, and tests.'
disable-model-invocation: false
---

# Add a native tool

Native tools are wired across three packages. `ToolNameSchema` is `z.string()` (open set), so there is no central name registry — the two sources of truth are `baseTools` (what the model is offered) and the `invokeNativeTool` switch (dispatch).

## Steps

1. **Schema** — `packages/types/src/index.ts`: add a Zod argument schema (e.g. `XxxToolSchema`) plus the exported `z.infer` type. Follow existing patterns (`ShellCallSchema`, `ReadToolSchema`, `GrepToolSchema`).

2. **Register** — `packages/agent/config/tools.ts`: add a `ModelTool` entry to `baseTools` (name, description, parameters JSON schema). This is the single source of truth for tools advertised to the model.

3. **Implement** — `packages/agent/tools/<name>.ts`: write the native function. Patterns: `filesystem.ts`, `shell.ts`, `grep.ts`, `webSearch.ts`.

4. **Dispatch** — `packages/agent/tools/executor.ts`:
   - import the schema + implementation;
   - add a `case` in the `invokeNativeTool` switch: Zod `safeParse` → call → `ok(...)` / `invalidArgs`;
   - add `computeToolStats` / `computeToolPages` branches if the CLI should show stats/pages;
   - add to `captureBeforeContent` if the tool mutates files (enables diff/undo).

5. **Permissions** (only if the tool mutates state or runs shell): call `deps.requestPermission` the way `executeShellCall` does. It short-circuits on `alwaysAllowBash` / `bypassPermissions`, otherwise emits `ContentType.permission` and waits for the CLI response.

6. **Agent** — `packages/agent/agent.ts` usually needs NO change (executor, result persistence, and permission plumbing are generic). Touch it only if the tool needs agent state (like shell's background-process registry).

7. **CLI rendering** — `packages/cli/src/utils/toolCallHistory.ts` `applyToolResult` is generic (handles `before`/`stats`/`pages`). Only add rendering in `ToolCallMessage.tsx` / `toolCallBullets.ts` if the tool needs special display.

8. **Test** — `packages/agent/agent.test.ts`: stub the LLM with `Bun.serve` SSE, drive the tool call, assert the persisted `Role.tool` row and the emitted `ContentType.tool_result` event. Unit-test pure helpers in `packages/agent/tools/executor.test.ts`.

## Verify

```bash
bun run --filter @baby-panda/agent type-check
bun test packages/agent
bun run lint
```
