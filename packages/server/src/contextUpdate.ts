import type { BabyPandaAgent } from '@baby-panda/agent';

export type ModelState = ReturnType<BabyPandaAgent['getModelState']>;

/**
 * Builds the payload for a `context-update` setting event.
 *
 * Context updates may be stale relative to a bypass toggle: one emitted
 * before the toggle can be delivered after the CLI's optimistic flip and
 * would overwrite its badge/ref with the old value. Bypass state is
 * therefore synchronized only on connect (the initial setting push) and on
 * explicit toggle acks, never on context updates.
 */
export function buildContextUpdatePayload(state: ModelState): Partial<ModelState> {
  const contextState: Partial<ModelState> = { ...state };
  delete contextState.bypassPermissions;
  return contextState;
}
