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
