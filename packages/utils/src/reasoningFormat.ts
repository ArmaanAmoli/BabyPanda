/**
 * Pure formatters for reasoning timing and token display.
 * Shared between agent (turn telemetry) and CLI (UI rendering).
 */

/** Format milliseconds as 8s, 1m 4s, 1h 2m 3s (minimum 1s). */
export function formatDuration(ms: number): string {
	const seconds = Math.max(1, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
	const hours = Math.floor(minutes / 60);
	const remainingMinutes = minutes % 60;
	return `${hours}h ${remainingMinutes}m ${remainingSeconds}s`;
}

/** Format token count as 847 tokens, 1.2k tokens. */
export function formatTokens(tokens: number): string {
	if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k tokens`;
	return `${tokens} tokens`;
}

/**
 * Format the bracket: (8s · ↓ 1.2k tokens)
 * Omits the token part when tokens is 0.
 */
export function formatBracket(durationMs: number, outputTokens: number): string {
	const timePart = formatDuration(durationMs);
	if (outputTokens <= 0) return `(${timePart})`;
	return `(${timePart} · ↓ ${formatTokens(outputTokens)})`;
}