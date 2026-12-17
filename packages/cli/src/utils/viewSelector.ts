/**
 * View selector model for the subagent view. The prompt box shows the
 * currently pending view; arrow keys cycle it, Enter applies it.
 *
 * `'main'` is always the first option and stands for the parent agent's
 * transcript. Every other option is a subagent call id, labelled with the
 * name the model gave that run, so the row reads as work rather than as ids.
 */

export const MAIN_VIEW = 'main';

export type ViewId = string;

export interface ViewOption {
	id: ViewId;
	/** Row label: `main`, or the subagent's name. */
	label: string;
}

/** `main` first, then one option per spawned subagent, in spawn order. */
export function buildViewOptions(
	subagents: readonly {callId: string; name: string}[],
): ViewOption[] {
	return [
		{id: MAIN_VIEW, label: MAIN_VIEW},
		...subagents.map(subagent => ({
			id: subagent.callId,
			label: subagent.name,
		})),
	];
}

/** Label of one option, falling back to its id when it is not listed. */
export function viewLabel(options: readonly ViewOption[], id: ViewId): string {
	return options.find(option => option.id === id)?.label ?? id;
}

/**
 * Whether there is more than the parent transcript to switch to — i.e. whether
 * the view selector is offered at all. The single source of truth for the
 * `length > 1` check, so the row, the prompt box and the key-ownership rule
 * all agree on when a selector exists.
 */
export function hasMultipleViews(options: readonly ViewOption[]): boolean {
	return options.length > 1;
}

/**
 * Whether the view selector owns the arrow keys and Enter right now.
 *
 * The selector only borrows those keys when the editor cannot use them: the
 * prompt is empty, or the box is disabled while a subagent's transcript is on
 * screen. It is offered at all only once there is more than `main` to switch
 * to. `App` computes this once and hands the result to both the prompt box
 * (which answers the keys) and the responding row (which draws the hint), so
 * the hint and the keys can never drift apart.
 */
export function isViewSelectorActive(
	options: readonly ViewOption[],
	promptEmpty: boolean,
	promptDisabled: boolean,
): boolean {
	return hasMultipleViews(options) && (promptEmpty || promptDisabled);
}

/** Cyclic move through `options`; `direction` is +1 (down) or -1 (up). */
export function cycleView(
	options: readonly ViewOption[],
	current: ViewId,
	direction: 1 | -1,
): ViewId {
	if (options.length === 0) return MAIN_VIEW;
	const index = options.findIndex(option => option.id === current);
	const start = index === -1 ? 0 : index;
	const next = (start + direction + options.length) % options.length;
	return options[next]?.id ?? MAIN_VIEW;
}
