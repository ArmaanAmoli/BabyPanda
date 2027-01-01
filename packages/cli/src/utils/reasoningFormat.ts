/**
 * Pure formatters for the reasoning UI bracket.
 * Re-exports shared formatters from @baby-panda/utils and adds CLI-specific formatBracket.
 */
import { formatDuration, formatTokens } from '@baby-panda/utils';

export { formatDuration, formatTokens };

/**
 * Format the bracket: (8s · ↓ 1.2k tokens)
 * Omits the token part when tokens is 0.
 */
export function formatBracket(durationMs: number, outputTokens: number): string {
	const timePart = formatDuration(durationMs);
	if (outputTokens <= 0) return `(${timePart})`;
	return `(${timePart} · ↓ ${formatTokens(outputTokens)})`;
}