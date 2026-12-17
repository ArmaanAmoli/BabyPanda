import {describe, expect, test} from 'bun:test';
import {
	MAIN_VIEW,
	buildViewOptions,
	cycleView,
	hasMultipleViews,
	isViewSelectorActive,
	viewLabel,
} from './viewSelector';

describe('buildViewOptions', () => {
	test('main is always first, then one option per subagent', () => {
		const options = buildViewOptions([
			{callId: 'call-1', name: 'auth-map'},
			{callId: 'call-2', name: 'db-review'},
		]);
		expect(options.map(option => option.id)).toEqual([
			MAIN_VIEW,
			'call-1',
			'call-2',
		]);
		expect(options.map(option => option.label)).toEqual([
			'main',
			'auth-map',
			'db-review',
		]);
	});

	test('with no subagents there is only main, so the selector stays hidden', () => {
		expect(buildViewOptions([])).toEqual([{id: MAIN_VIEW, label: MAIN_VIEW}]);
	});
});

describe('hasMultipleViews', () => {
	test('false while there is only the parent transcript', () => {
		expect(hasMultipleViews(buildViewOptions([]))).toBe(false);
	});

	test('true once a subagent has been spawned', () => {
		expect(
			hasMultipleViews(
				buildViewOptions([{callId: 'call-1', name: 'auth-map'}]),
			),
		).toBe(true);
	});
});

describe('isViewSelectorActive', () => {
	const multi = buildViewOptions([{callId: 'call-1', name: 'auth-map'}]);
	const mainOnly = buildViewOptions([]);

	test('inactive while there is only main to show', () => {
		expect(isViewSelectorActive(mainOnly, true, false)).toBe(false);
		expect(isViewSelectorActive(mainOnly, false, true)).toBe(false);
	});

	test('active while the prompt is empty and there is more than main', () => {
		expect(isViewSelectorActive(multi, true, false)).toBe(true);
	});

	test('active while the box is disabled, even with text in the prompt', () => {
		// A disabled box (a subagent's transcript on screen) must never trap the
		// user: the selector owns the keys regardless of leftover text.
		expect(isViewSelectorActive(multi, false, true)).toBe(true);
	});

	test('inactive once the editor has text and the box is enabled', () => {
		expect(isViewSelectorActive(multi, false, false)).toBe(false);
	});
});

describe('viewLabel', () => {
	test('labels a listed view with its name', () => {
		const options = buildViewOptions([{callId: 'call-1', name: 'auth-map'}]);
		expect(viewLabel(options, 'call-1')).toBe('auth-map');
		expect(viewLabel(options, MAIN_VIEW)).toBe('main');
	});

	test('falls back to the id for a view that is no longer listed', () => {
		expect(viewLabel(buildViewOptions([]), 'call-9')).toBe('call-9');
	});
});

describe('cycleView', () => {
	const options = buildViewOptions([
		{callId: 'call-1', name: 'auth-map'},
		{callId: 'call-2', name: 'db-review'},
	]);

	test('moves down and up through the options', () => {
		expect(cycleView(options, MAIN_VIEW, 1)).toBe('call-1');
		expect(cycleView(options, 'call-1', 1)).toBe('call-2');
		expect(cycleView(options, 'call-2', -1)).toBe('call-1');
	});

	test('wraps at both ends', () => {
		expect(cycleView(options, 'call-2', 1)).toBe(MAIN_VIEW);
		expect(cycleView(options, MAIN_VIEW, -1)).toBe('call-2');
	});

	test('an unlisted current view restarts from main', () => {
		expect(cycleView(options, 'call-removed', 1)).toBe('call-1');
		expect(cycleView(options, 'call-removed', -1)).toBe('call-2');
	});

	test('an empty option list can only be main', () => {
		expect(cycleView([], 'call-1', 1)).toBe(MAIN_VIEW);
		expect(cycleView([], MAIN_VIEW, -1)).toBe(MAIN_VIEW);
	});
});
