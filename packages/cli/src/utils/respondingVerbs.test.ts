import {describe, expect, test} from 'bun:test';
import {
	RESPONDING_VERBS,
	SEASON_COLORS,
	VERB_SEASONS,
	getVerbColor,
	getVerbSeason,
	randomSeasonColor,
	type Season,
} from './respondingVerbs';

const SEASONS: Season[] = ['spring', 'summer', 'autumn', 'winter', 'rainy'];

describe('responding verbs', () => {
	test('the verb list is exactly the classified verbs', () => {
		expect(RESPONDING_VERBS).toEqual(Object.keys(VERB_SEASONS));
		expect(RESPONDING_VERBS.length).toBeGreaterThan(0);
	});

	test('every verb is classified into a known season', () => {
		for (const verb of RESPONDING_VERBS) {
			expect(SEASONS).toContain(VERB_SEASONS[verb]);
		}
	});

	test('every season is actually used', () => {
		const used = new Set(Object.values(VERB_SEASONS));
		for (const season of SEASONS) {
			expect(used.has(season)).toBe(true);
		}
	});

	test('no verb is duplicated', () => {
		expect(new Set(RESPONDING_VERBS).size).toBe(RESPONDING_VERBS.length);
	});
});

describe('season colours', () => {
	test('every season has a six-digit hex colour', () => {
		for (const season of SEASONS) {
			expect(SEASON_COLORS[season]).toMatch(/^#[0-9a-f]{6}$/);
		}
	});

	test('the five seasons are all distinct colours', () => {
		const colours = SEASONS.map(season => SEASON_COLORS[season]);
		expect(new Set(colours).size).toBe(SEASONS.length);
	});

	test('randomSeasonColor always returns one of the season colours', () => {
		const colours = new Set(Object.values(SEASON_COLORS));
		for (let attempt = 0; attempt < 100; attempt++) {
			expect(colours.has(randomSeasonColor())).toBe(true);
		}
	});
});

describe('getVerbSeason / getVerbColor', () => {
	test('a known verb resolves to its season and that season colour', () => {
		expect(getVerbSeason('Basking')).toBe('summer');
		expect(getVerbColor('Basking')).toBe(SEASON_COLORS.summer);
		expect(getVerbSeason('Hibernating')).toBe('winter');
		expect(getVerbColor('Hibernating')).toBe(SEASON_COLORS.winter);
	});

	test('an unknown verb falls back to spring rather than crashing', () => {
		expect(getVerbSeason('NotAVerb')).toBe('spring');
		expect(getVerbColor('NotAVerb')).toBe(SEASON_COLORS.spring);
	});
});
