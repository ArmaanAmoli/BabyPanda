# ADR 0001: `isToolResult` flag on user-role messages

- **Status:** Accepted
- **Date:** 2026-12-05 (introduced in `038328e`)
- **Scope:** `packages/types` (`UserMessageSchema`), `packages/agent` (tool executor, `cleanMessages`), `packages/cli` (history rendering)

## Context

The `view_image` tool must inject an actual image into the conversation so the
model can see it. The provider API only accepts images as **user-role
multimodal content** — there is no "tool image" role in the wire format. So the
tool builds a user message carrying the image parts:

```ts
// packages/agent/tools/executor.ts (executeViewImage)
const imageMessage: UserMessage = {
  role: Role.user,
  isToolResult: true,
  content: [
    { type: 'text', text: `[view_image] ${parsed.data.path}` },
    { type: 'image', image: dataUrl },
  ],
};
```

The message must be `role: user` to reach the model, but the user never typed
it. Without a marker, the CLI transcript would render it as a user bubble — a
phantom message the user never wrote.

## Decision

Mark tool-injected user-role messages with an optional boolean flag on
`UserMessage` instead of inventing a new role:

```ts
// packages/types/src/index.ts (UserMessageSchema)
isToolResult: z.boolean().default(false).optional(),
```

The flag has three consumers, each handling the message differently:

1. **CLI rendering** (`packages/cli/src/services/requests.ts`): rows with
   `isToolResult === true` are skipped — no user bubble. The user only sees the
   `view_image` tool-call bullet ("Image loaded: …").
2. **Provider payload** (`packages/agent/utils/cleanMessages.ts`): the flag is
   destructured away before the message is sent to the provider. The model
   receives the image content but never sees the flag. Tests guard this
   (`client.test.ts`, `agent.test.ts`): the serialized request body must not
   contain `isToolResult`.
3. **Database**: the flag is persisted in the message row, so history reload
   can distinguish tool-injected rows from real user input.

`.default(false)` keeps rows written before the flag existed parseable as
ordinary user messages — no migration needed.

## Alternatives considered

- **A dedicated role (e.g. `role: 'tool_image'`).** Rejected: the provider API
  dictates the wire shape — images ride on user-role messages. A new role would
  require translating back to `user` on every provider call, adding a mapping
  layer for no gain.
- **A separate message type / table for tool-injected content.** Rejected: the
  image must occupy its sequence position in the conversation history the model
  sees, which the single message queue already provides.
- **No marker (render everything user-role as a user bubble).** Rejected: the
  transcript would show messages the user never typed.

## Consequences

- **Positive:** minimal marker that survives the full round trip — persisted as
  user, rendered as tool output, stripped before the wire. Backward compatible
  with pre-flag rows. The provider never sees CLI-internal metadata.
- **Negative / cautions:**
  - `isToolResult` is CLI-internal metadata living on a provider-facing type;
    any code path that serializes a `UserMessage` to the provider must strip it
    (currently guaranteed only by `toApiMessages` in `cleanMessages.ts`). The
    tests asserting the flag never reaches the wire are the safety net.
  - The flag is a single boolean; if more than one kind of tool-injected user
    content appears, a discriminator (e.g. `toolResultOf: toolCallId`) may be
    needed instead.
