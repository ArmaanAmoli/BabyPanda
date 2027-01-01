# PDR 0001: Async (Background) Subagents

**Status:** Approved — design signed off by product owner; ready for implementation
**Date:** 2026-12-25
**Branch:** `feat/async-subagent`
**Scope:** `packages/agent`, `packages/types`, `packages/server`, `packages/cli`, `packages/db`
**Provenance:** Produced via a structured design-grilling session (4 rounds); every decision below was explicitly confirmed. This document is the source of truth for implementing async subagents.

## 1. Problem

BabyPanda supports only **synchronous** subagents today. When the parent calls the `sub_agent` tool, the parent's turn blocks (`await Promise.allSettled` in `packages/agent/tools/executor.ts`) until every child finishes. There is no way to run a subagent in the background, keep the parent working, and get notified on completion.

This PDR specifies an **async (background) subagent** mode — similar to Claude Code / OpenCode — while leaving sync behavior unchanged.

## 2. Goals

- Add an `async` mode to `sub_agent` so the parent can spawn background subagents and continue working immediately.
- Make async subagents **reusable, persistent, and interactive**: each has its own session + history and can receive prompts from both the user and the parent.
- Deliver subagent results to the parent out-of-band **without breaking OpenAI message ordering**.
- Give the parent tools to manage subagents: send, list, kill, dismiss.
- Provide a CLI **agent list** to view / switch / kill subagents, with independent per-chat state.
- Guarantee reliability: session-tagged events, concurrent-safe DB writes, kill aborts running work, clean exit.

## 3. Non-goals

- No change to sync subagent behavior.
- No hard cap on concurrent async subagents (v1).
- No auto-resume on restart (subagents reappear idle; resumed only on demand).
- Async subagents cannot spawn async subagents.

## 4. Requirements

### 4.1 Invocation

- Add `async: boolean` (default `false`) to the `sub_agent` tool schema (`SubAgentSchema`, `packages/types/src/index.ts`; baseTools entry `packages/agent/config/tools.ts`).
- `async: true` → start the subagent in the background; return control to the parent immediately (no blocking).
- The immediate tool result (the OpenAI-mandated `Role.tool` reply for the `sub_agent` call) carries the spawned subagent's **id + name/details**, so the parent can manage it right away.
- The **UI** shows a compact indicator, e.g. "spawned N background agents."

### 4.2 Lifecycle & states

- States: **running**, **idle**, **killed**.
- Async subagents are **not single-use**: own session + history; accept prompts from user AND parent.
- **dismiss** — stops a running subagent but does **not** kill it; it stays **resumable** (idle); its session is **kept**. Both the parent (tool) and the user (CLI) can dismiss.
- **kill** — terminal: aborts the subagent, **deletes its session**, and it cannot come back. It vanishes from the list immediately (no tombstone).
- **Persistence across restart**: async subagent sessions persist in SQLite. On app close, running subagents are **stopped but their sessions are kept**; on reopen they **reappear as idle** and are resumable on demand (never auto-resumed). A session is deleted **only** on explicit kill.
- Async subagents **cannot spawn async** subagents; they may spawn **sync** ones (the `sub_agent` tool is forced to `async:false` inside an async subagent).
- No hard cap on concurrent async subagents.
- Purpose-based tool restrictions + purpose system prompt are kept (Explore/Plan read-only; General = base tools minus recursive async).
- **Duplicate names**: the `session` table has a unique index on `(project_directory, name)` for mains only (`parent_session_id IS NULL`); per-parent uniqueness is enforced by the partial index `session_parent_name_unique` (`parent_session_id IS NOT NULL`). A create-time check (`subAgentNameExists`) returns a fail-fast structured tool error on collision — no auto-suffix.

### 4.3 Reporting to the parent

- Every time a subagent's loop stops, its **final message content only** (no reasoning, no tool calls) is sent to the parent as a **user-role message with `isInjected: true`**, labeled with the subagent's id + name, and rendered as a distinct labeled block in the parent chat.
- Reuse the existing **`isInjected`** flag (ADR 0001) and add **`subAgentId` / `subAgentName`** fields; strip them before the provider (`toApiMessages`).
- **Never** insert a result between an assistant `tool_calls` message and its tool results.
- Injection is **queued into `userMessageQueue`** (like user messages) and delivered at the next safe point (the next loop iteration, after tool results are persisted and before the next model call). If the parent is idle, start a new parent turn.
- Edge cases (all labeled with id + name): empty output → "finished with no final output"; failure → "failed: <error>"; kill → "was killed."
- **Notifications**: subagent finishes → result notification; fails → notification; **user**-kills → injected "user killed subagent <id/name>"; **user**-dismisses → injected "user dismissed subagent <id/name>". Parent-initiated kill/dismiss return a **tool result only** (no injection — the parent already knows).

### 4.4 Parent tools

Four tools: **`send_to_subagent`**, **`list_subagents`**, **`kill_subagent`**, **`dismiss_subagent`**.

- `list_subagents` returns each subagent's status and is how the parent discovers persisted subagents after a reopen.

### 4.5 CLI

- **Agent list below the prompt box**: main agent pinned on top, then subagents in spawn order; each row shows name + status + ● (chat on screen) / ○ (others).
- The list is a **fit-to-height viewport**; overflow is scrolled with **arrow keys** (not mouse); the selection follows the viewport.
- Navigation: Down (cursor on last prompt line) → focus the list; Up/Down move through it; Enter switches chat; Up from the top item (or Esc) returns to the prompt.
- Each chat keeps its own **history, streaming output, scroll position, and unsent draft**; background agents keep running while hidden.
- **Confirmed implementation approach:** reuse the existing **ChatBox** element and simply **swap the messages array** (keep multiple arrays; only the active one is visible). Do not rebuild the chat rendering.
- Keybindings: **`d` = dismiss**, **`x` = kill** (with a confirmation prompt for the terminal kill). The main agent cannot be dismissed or killed.
- Inside a subagent's chat, all skills and slash commands work, including **changing that subagent's model** without affecting other agents.

### 4.6 Permissions

- Async subagents **inherit the parent's permission mode**.
- Permission prompts are **tagged by session** and surfaced as a **badge** on the list item; the user switches to that subagent's chat to respond (Allow / Don't Allow / Always Allow).
- The subagent **blocks until answered** (no timeout — accepted limitation).

### 4.7 Reliability

- **Session tagging**: add a `sessionId`/`chatId` field to the WS event envelope; the server stamps every event with the emitting agent's session; the CLI routes events to the right chat over the existing connection.
- **SQLite**: add `PRAGMA busy_timeout` so concurrent writes don't raise lock errors.
- **Kill/dismiss abort**: introduce an `AbortController`/`AbortSignal` threaded through `client.chatCompletion`/`_attempt` and the stream loop; cancel running tools (reuse `kill_shell` for shell); add a loop-stop flag. This is the largest new-infrastructure item.
- **Exit**: stop running subagents, keep their sessions.
- **Interrupted-history repair (new)**: on context load, if a history ends with an assistant `tool_calls` message whose tool results are missing/incomplete, **drop** that message and any orphaned trailing `tool` rows, and **reflect the deletion in the DB** (delete rows + adjust `messages_count`; requires a new delete helper). This runs for the main agent too, so a crashed main agent also recovers.

## 5. Acceptance criteria

- The parent keeps working while two or more subagents run.
- Results that arrive mid-tool-call produce a valid message history.
- The user can switch chats, prompt a subagent, change its model, and kill it.
- Sync subagents behave exactly as before.
- Tests cover message ordering, result injection, and kill cleanup.

## 6. Deviations from the original spec (all explicitly confirmed)

1. Spec §1 tool result "Subagent <id> started…" → now carries **id + name/details**; the UI shows a compact count.
2. Spec §2 "idle subagent's session is deleted on dismissed **or** killed" → now **only kill deletes**; dismiss keeps it resumable.
3. Spec §6 "Exiting cleans up all subagents" → now exit **stops but keeps** sessions; they reappear idle on reopen.
4. Spec §4 parent tools (send/list/kill) → **added `dismiss_subagent`** (4th tool).
5. **Added**: dismiss notifies the parent (user-initiated dismiss/kill inject a notification).
6. **Added**: interrupted-history repair for dangling `tool_calls` (the main agent did not handle this before).
7. **Added**: on reopen, inject a summary prompt into the parent's context about existing subagents ("N background subagent(s) from earlier are idle or were interrupted. Use list_subagents for details.").

## 7. Key codebase facts for implementers

- `isInjected` already exists: `UserMessageSchema.isInjected` (`packages/types/src/index.ts:171`), stored in the message `content` JSON, survives reload, stripped by `toApiMessages` (`packages/agent/utils/cleanMessages.ts:106`). ADR 0001. The CLI currently **hides** `isInjected` messages (`packages/cli/src/services/requests.ts:281`) — this must change so subagent results render as labeled blocks.
- Subagent permission prompts **block forever**: `waitForPermission` (`packages/agent/agent.ts:616`) has no timeout and resolves only on `setPermission`. `registerActiveSubAgent` propagates `bypassPermissions` only.
- **No abort mechanism exists**: no `AbortController`/`AbortSignal` in `packages/agent`; `client.chatCompletion`→`_attempt` is a plain axios stream; only post-stream socket destroy (`agent.ts:1004`); `kill` exists only for shell (`kill_shell`).
- **Dangling `tool_calls` are not handled**: on reload, `cleanMessages` passes history through as-is; there is no detection/repair; a history ending in assistant `tool_calls` with no results would be rejected by the provider (400). There is no `deleteMessage` helper (only `deleteSession` cascade). `createMessage` sets `seq = messages_count` then increments (`packages/db/src/methods.ts`); the agent mirrors this via `nextSequence` (`agent.ts:279`). Deleting trailing rows needs a manual `messages_count` adjust + a new delete helper.
- `sub_agent` tool: `SubAgentSchema(subagentName, prompt, purpose[Explore|Plan|General], model, reasoningEffort)`, all required. baseTools `packages/agent/config/tools.ts:509`; dispatch `packages/agent/tools/executor.ts:280-330` (`Promise.allSettled` blocks the parent). Impl: `packages/agent/tools/subagent/executeSubAgent.ts` + `main.ts` (`BabyPandaSubAgent extends BabyPandaAgent`).
- Sync child: own session (`createSession(parent.sessionId)`), own purpose system prompt (not parent history), own model, restricted tools, inherits `bypassPermissions`. Result = `SubAgentResult` JSON → `Role.tool` row in the parent. `deleteSession` after (use-and-throw).
- Agent loop (`packages/agent/agent.ts`): `message()` queues → `userMessageQueue`; `isRunning` flag; `loop()` `while(true)`; persists user messages with `seq`; compaction at 75% context; `tool_calls` → `executeTool` → `toolCallDone`; stops when `toBreak && queue empty` → `isRunning=false`, `emit('end')`.
- DB: `session(id ulid, parent_session_id, messages_count, project_directory, name, provider/model/reasoning_effort)`, `message(id, session_id, content JSON, role, seq)`. `bun:sqlite`, WAL, `synchronous=FULL`, **no `busy_timeout`**, 3×5s `SQLITE_BUSY` retry, no write queue. Migrations are embedded strings in `packages/db/src/migrations.ts`, tracked in `babypanda_migrations`.
- WS: `WsEventTypeSchema` = permission, message, setting, tool, tool_result, skill, compaction, subagent, mcp. `WsCommonMessage = {eventType, payload}` has **no session id**. Server: `wsCollection` + `agentStore` are `Map<sessionId, …>`, `sessionId` from `/ws?sessionId=`. One agent + one socket per sessionId. Subagent events go only to the parent's socket. CLI: single `sessionId` (`useSession`), one connection.
- CLI: `SubAgentsProvider` holds N transcripts keyed by `callId`; `App` renders `ChatBox` XOR `SubAgentView` (no list). View switch is a cyclic up/down/Enter selector (promptBox intercepts arrows when the prompt is empty). Global singleton state: history, draft (App), scroll (VirtualizedList local, **lost on unmount**), focus (VisibleMessages), expand (ToolCallUi/ReasoningUi), responding (Settings, global), model (Settings, global). `promptEnabled = activeSubAgent == null`. Slash commands: `SLASH_COMMANDS` (`app.tsx:84`) + dynamic skills. No per-subagent model control. No AgentList component. The `bottomHeight`/`chatHeight` arithmetic in `app.tsx` is the choke point for giving the list rows.

## 8. Known limitations / edge cases

- Permission prompts block indefinitely (no timeout) — accepted for v1.
- Duplicate subagent names return a fail-fast structured tool error (no auto-suffix).
- Resuming a subagent interrupted mid-turn relies on the interrupted-history repair (§4.7).
- Async subagents share the parent process/event loop (no worker isolation); a long-running subagent interleaves with the parent.

## 9. Testing requirements

Focused unit tests (mocked provider), colocated `*.test.ts` per the `test-writing` skill:

- **Message ordering**: an injected result is never placed between an assistant `tool_calls` message and its tool results.
- **Result injection**: results arriving while the parent is busy are queued and flushed at the next safe point; an idle parent starts a new turn.
- **Kill cleanup**: killing a subagent aborts its model request + running tools and deletes its session.

## 10. Suggested implementation phasing

1. **Agent/DB core**: `async` flag + schema; persistent subagent sessions; result injection via `userMessageQueue`; interrupted-history repair; `busy_timeout`; abort machinery.
2. **Parent tools**: `send_to_subagent`, `list_subagents`, `kill_subagent`, `dismiss_subagent`.
3. **Server/WS**: session-tagged event envelope; routing; per-subagent settings.
4. **CLI**: agent list + navigation; per-chat state via ChatBox messages-array swap; dismiss/kill keybindings; per-subagent model control.
5. **Tests** throughout; update `docs/commands.md` / `docs/shortcut.md` and add an ADR if architectural decisions emerge.
