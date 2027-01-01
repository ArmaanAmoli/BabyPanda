import React, {useEffect, useRef, useState} from 'react';
import {Text, Box} from 'ink';
import {
	RESPONDING_VERBS,
	getVerbColor,
	randomSeasonColor,
} from '../utils/respondingVerbs';
import {shimmerCharColor, shimmerPosition} from '../utils/shimmer';
import {formatBracket} from '../utils/reasoningFormat';

/** Milliseconds between two frames of the gloss animation. */
const ANIMATION_FRAME_MS = 70;

/** The trailing ellipsis that marks a verb as still in progress. */
const VERB_ELLIPSIS = '…';

/** A random verb, optionally different from `exclude`. */
function pickVerb(exclude?: string): string {
	const count = RESPONDING_VERBS.length;
	if (count === 0) return '';
	if (count === 1) return RESPONDING_VERBS[0]!;
	let next = RESPONDING_VERBS[Math.floor(Math.random() * count)]!;
	while (next === exclude) {
		next = RESPONDING_VERBS[Math.floor(Math.random() * count)]!;
	}

	return next;
}

/**
 * An ever-increasing frame counter while `active`, reset to 0 otherwise. The
 * verb's gloss reads its sweep position from it, so the animation only runs
 * while the agent is live.
 */
function useAnimationTick(active: boolean, intervalMs: number): number {
	const [tick, setTick] = useState(0);

	useEffect(() => {
		if (!active) {
			setTick(0);
			return;
		}

		const interval = setInterval(
			() => setTick(previous => previous + 1),
			intervalMs,
		);
		return () => {
			clearInterval(interval);
		};
	}, [active, intervalMs]);

	return tick;
}

/**
 * The verb currently on screen.
 *
 * It is chosen when the row first mounts and then holds still — the verb is a
 * label for the current kind of work, not a decoration that ticks on a timer.
 * It rotates only when `activityKey` changes, i.e. when the stream switches
 * between prose and thinking or a new tool call is appended. While idle the
 * latest key is kept in sync, so merely toggling `active` never rotates the
 * verb on its own.
 */
function useRespondingVerb(active: boolean, activityKey: string): string {
	const [verb, setVerb] = useState(() => pickVerb());
	const lastKey = useRef(activityKey);

	useEffect(() => {
		if (!active) {
			lastKey.current = activityKey;
			return;
		}
		if (lastKey.current !== activityKey) {
			lastKey.current = activityKey;
			setVerb(current => pickVerb(current));
		}
	}, [active, activityKey]);

	return verb;
}

/**
 * The colour the `Compacting` verb is drawn in.
 *
 * Compaction is not one of the seasonal verbs, so it has no season of its own;
 * it borrows one. A fresh season is rolled each time a compaction begins, so
 * the word never settles on the same hue twice, and it holds that hue for the
 * whole compaction.
 */
function useRandomSeasonColor(active: boolean): string {
	const [color, setColor] = useState(() => randomSeasonColor());

	useEffect(() => {
		if (!active) return;
		setColor(randomSeasonColor());
	}, [active]);

	return color;
}

export interface RespondingActivityProps {
	/** A response is streaming, so the activity is shown at all. */
	responding: boolean;
	/** `Compacting` / `Awaiting permission` / `Responding` (see activityLabel). */
	statusLabel: string;
	/**
	 * Names the agent's current activity (see activitySignature). The verb
	 * rotates whenever this changes.
	 */
	activityKey: string;
	/** Turn start time (epoch ms) for the bracket timer. */
	turnStartTime?: number;
	/** Current output token count for the bracket. */
	turnOutputTokens?: number;
}

/**
 * What the run is doing, drawn with the seasonal gloss: while the model simply
 * responds, a verb from the seasonal list in its season's colour; while a
 * compaction owns the run, `Compacting` in a randomly rolled season colour;
 * while a permission prompt owns the run, that state in plain dim text. Renders
 * nothing while idle.
 *
 * The bracket (time · tokens) is shown in Responding, Compacting, and
 * Awaiting permission states. Only the verb shimmers; the bracket is dim.
 */
export function RespondingActivity({
	responding,
	statusLabel,
	activityKey,
	turnStartTime,
	turnOutputTokens = 0,
}: RespondingActivityProps) {
	const isResponding = responding && statusLabel === 'Responding';
	const isCompacting = responding && statusLabel === 'Compacting';

	const verb = useRespondingVerb(responding, activityKey);
	const compactionColor = useRandomSeasonColor(isCompacting);
	const tick = useAnimationTick(responding, ANIMATION_FRAME_MS);

	if (!responding) return null;

	// What to draw with the gloss, or null to fall back to a plain label.
	const shimmer = isResponding
		? {word: `${verb}${VERB_ELLIPSIS}`, color: getVerbColor(verb)}
		: isCompacting
			? {word: `Compacting${VERB_ELLIPSIS}`, color: compactionColor}
			: null;

	const now = Date.now();
	const durationMs = turnStartTime ? now - turnStartTime : 0;
	const bracket = formatBracket(durationMs, turnOutputTokens);

	if (shimmer) {
		const characters = Array.from(shimmer.word);
		const position = shimmerPosition(tick, characters.length);
		return (
			<Box flexDirection="row" height={1} flexShrink={0}>
				<Text wrap="truncate">
					{characters.map((character, index) => (
						<Text
							key={index}
							color={shimmerCharColor(shimmer.color, index, position)}
						>
							{character}
						</Text>
					))}
				</Text>
				<Text> </Text>
				<Text dimColor wrap="truncate">{bracket}</Text>
			</Box>
		);
	}

	// Awaiting permission: plain dim label + bracket
	return (
		<Box flexDirection="row" height={1} flexShrink={0}>
			<Text dimColor>{statusLabel}</Text>
			<Text> </Text>
			<Text dimColor wrap="truncate">{bracket}</Text>
		</Box>
	);
}
