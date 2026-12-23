---
name: 'trace-ws-event'
description: 'Use when adding or tracing a WebSocket event end-to-end in BabyPanda (agent → server → CLI), such as new event types, the permission flow, or tool call/result events. Includes the wiring map and the ordered checklist for adding an event.'
disable-model-invocation: false
---

# WebSocket events

Events flow: agent emits → server forwards → CLI dispatches. A missing case on either the server or CLI side silently drops the event.

## Wiring map

- **Types** — `packages/types/src/index.ts`:
  - `WsEventTypeSchema = z.enum(['permission','message','setting','tool','tool_result','skill','compaction','subagent','mcp'])`
  - `WsEventMessageSchema` (discriminated union on `eventType`), `WsCommonMessageSchema`
  - `ContentType` enum: `content`, `reasoning_content`, `tool_call`, `tool_result`, `unidentified`, `permission`, `error`
- **Agent emit** — `packages/agent/agent.ts` `loop()` emits `ContentType.*` and `WsEventTypes.*` events; tool results via `persistAndEmitToolResult`.
- **Server** — `packages/server/src/webSocket.ts`:
  - `onOpen`: attaches `babyPanda.on(eventName, handler)` per agent event; each handler sends `{ eventType: WsEventTypes.X, payload }` as `WsCommonMessage`.
  - `onMessage`: parses `WsEventMessageSchema`, switches on `eventType` (`permission` → `setPermission`/`setAllowAlwaysTrue`; `message` → `agent.message`; `skill` → `injectSkill`; `mcp`; `setting`).
- **CLI** — `packages/cli/src/context/WebSocket.tsx` `SocketProvider` `onmessage` parses `WsCommonMessageSchema` and dispatches per `eventType`; `components/permissionBox.tsx` renders Allow / Don't Allow / Always Allow; `components/ToolCallMessage.tsx` renders tool calls.

## Add a new WS event (ordered)

1. `packages/types/src/index.ts`: add the literal to `WsEventTypeSchema`; add a variant to `WsEventMessageSchema` (or a new payload schema + exported type).
2. `packages/server/src/webSocket.ts`: server→client add `babyPanda.on(...)` + `ws.send`; client→server add a `case` in the `onMessage` switch.
3. `packages/server/src/index.ts`: only if a new HTTP route is also needed.
4. `packages/cli/src/context/WebSocket.tsx`: add a `case` in the `onmessage` switch (parse the payload with its Zod schema).
5. CLI components/hooks to render or act on the event.
6. Test: assert the agent emits the event (`agent.on(...)`, see `packages/agent/agent.test.ts`). Note: there is no dedicated `webSocket.ts` test file; events are tested indirectly.

## Trace an existing event

Follow the chain: agent emit (`agent.ts`) → server forward (`webSocket.ts` `onOpen`) → CLI dispatch (`WebSocket.tsx` `onmessage`) → component.
