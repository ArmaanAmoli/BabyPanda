/**
 * Target state for a `/bypass` invocation: always the opposite of the
 * current badge state.
 *
 * The target is computed from the last intended value (tracked by the
 * caller) rather than from the rendered state, so two rapid invocations
 * before a re-render still produce opposite targets instead of both reading
 * the same stale `false`.
 */
export function nextBypassPermissions(current: boolean): boolean {
	return !current;
}
