/**
 * The responding verbs and the season each one belongs to.
 *
 * Claude Code animates a single highlight across one active verb while the
 * model works. This app keeps that idea but gives every verb a home: each is
 * classified into a season, and a season owns a base colour. The verb is drawn
 * in its season's colour and the gloss sweeps across it (see `shimmer.ts`), so
 * the colour of the word alone tells you which corner of the year it came from.
 *
 * The classification is deliberately thematic rather than scientific — a verb
 * joins the season whose imagery it evokes:
 *
 * - `spring` — growth, birth, awakening, blossom, young animals.
 * - `summer` — sun, warmth, water play, loose and energetic roaming.
 * - `autumn` — harvest, foraging, migration, rustling leaves, prepping.
 * - `winter` — ice, cold, denning, huddling for warmth, long sleep.
 * - `rainy`  — rain, mist, frogs, wading, anything wet.
 */

export type Season = 'spring' | 'summer' | 'autumn' | 'winter' | 'rainy';

/**
 * Every responding verb mapped to its season. The insertion order is the order
 * `RESPONDING_VERBS` yields, which is the order the verbs are first offered.
 */
export const VERB_SEASONS: Readonly<Record<string, Season>> = {
	// ---- spring: growth, awakening, new life, birdsong, blossom ----
	Acclimating: 'spring',
	Awakening: 'spring',
	Bamboozling: 'spring',
	Blossoming: 'spring',
	Booping: 'spring',
	Bouncing: 'spring',
	Branching: 'spring',
	Budding: 'spring',
	Canopying: 'spring',
	Chirping: 'spring',
	Clawing: 'spring',
	Climbing: 'spring',
	Cubbing: 'spring',
	Dangling: 'spring',
	Emerging: 'spring',
	Ferning: 'spring',
	Flapping: 'spring',
	Flitting: 'spring',
	Flourishing: 'spring',
	Fluttering: 'spring',
	Germinating: 'spring',
	Grazing: 'spring',
	Grooming: 'spring',
	Hanging: 'spring',
	Hatching: 'spring',
	Hopping: 'spring',
	Investigating: 'spring',
	'Jungle-gymming': 'spring',
	Jungling: 'spring',
	Keeping: 'spring',
	Nesting: 'spring',
	Nibbling: 'spring',
	Nudging: 'spring',
	Nuzzling: 'spring',
	Pandering: 'spring',
	Peeking: 'spring',
	Perching: 'spring',
	Pioneering: 'spring',
	Pollinating: 'spring',
	Reaching: 'spring',
	Scratching: 'spring',
	Shedding: 'spring',
	Sprouting: 'spring',
	Squawking: 'spring',
	Stretching: 'spring',
	Taming: 'spring',
	Uncurling: 'spring',
	Unfurling: 'spring',
	Vining: 'spring',
	Weaving: 'spring',
	Zookeeping: 'spring',

	// ---- summer: sun, warmth, water play, energetic freedom ----
	Adventuring: 'summer',
	Ambling: 'summer',
	Basking: 'summer',
	Beaming: 'summer',
	Breezing: 'summer',
	Bushwhacking: 'summer',
	Cavorting: 'summer',
	Dashing: 'summer',
	'Dilly-dallying': 'summer',
	Exploring: 'summer',
	Flopping: 'summer',
	Frolicking: 'summer',
	Galloping: 'summer',
	Gazing: 'summer',
	Hiking: 'summer',
	Leaping: 'summer',
	Lounging: 'summer',
	Meandering: 'summer',
	Moseying: 'summer',
	Paddling: 'summer',
	Panting: 'summer',
	Photosynthesizing: 'summer',
	Playing: 'summer',
	Prancing: 'summer',
	Rambling: 'summer',
	Rolling: 'summer',
	Roaming: 'summer',
	Safariing: 'summer',
	Sauntering: 'summer',
	Simmering: 'summer',
	Soaring: 'summer',
	Strolling: 'summer',
	Sunning: 'summer',
	Sunbathing: 'summer',
	Swinging: 'summer',
	Swooping: 'summer',
	Trumpeting: 'summer',
	Tumbling: 'summer',
	Wandering: 'summer',
	Wilding: 'summer',

	// ---- autumn: harvest, foraging, migration, rustling leaves ----
	Bellowing: 'autumn',
	Browsing: 'autumn',
	Burrowing: 'autumn',
	Camouflaging: 'autumn',
	Chattering: 'autumn',
	Chewing: 'autumn',
	Chomping: 'autumn',
	Clambering: 'autumn',
	Crunching: 'autumn',
	Digging: 'autumn',
	Feasting: 'autumn',
	Foraging: 'autumn',
	Gathering: 'autumn',
	Gnawing: 'autumn',
	Growling: 'autumn',
	Herding: 'autumn',
	Hooting: 'autumn',
	Hunting: 'autumn',
	Hustling: 'autumn',
	Lumbering: 'autumn',
	Migrating: 'autumn',
	Munching: 'autumn',
	Nosing: 'autumn',
	Preying: 'autumn',
	Prowling: 'autumn',
	Rooting: 'autumn',
	Rustling: 'autumn',
	Scampering: 'autumn',
	Scavenging: 'autumn',
	Scenting: 'autumn',
	Scouting: 'autumn',
	Scurrying: 'autumn',
	Searching: 'autumn',
	Seeking: 'autumn',
	Snacking: 'autumn',
	Sniffing: 'autumn',
	Stalking: 'autumn',
	Tracking: 'autumn',
	Trailing: 'autumn',
	Trampling: 'autumn',
	Trekking: 'autumn',
	Trotting: 'autumn',

	// ---- winter: ice, cold, denning, huddling, long sleep ----
	Chuffing: 'winter',
	Coiling: 'winter',
	Creeping: 'winter',
	Crouching: 'winter',
	Cuddling: 'winter',
	Disappearing: 'winter',
	Dozing: 'winter',
	Drifting: 'winter',
	Echolocating: 'winter',
	Gliding: 'winter',
	Grumbling: 'winter',
	Hibernating: 'winter',
	Hiding: 'winter',
	Howling: 'winter',
	Huddling: 'winter',
	Inching: 'winter',
	Lurking: 'winter',
	Napping: 'winter',
	Navigating: 'winter',
	Observing: 'winter',
	Pacing: 'winter',
	Patrolling: 'winter',
	Pawing: 'winter',
	Plodding: 'winter',
	Pouncing: 'winter',
	Purring: 'winter',
	Resting: 'winter',
	Roaring: 'winter',
	Shadowing: 'winter',
	Sheltering: 'winter',
	Slumbering: 'winter',
	Snoozing: 'winter',
	Snorting: 'winter',
	Stomping: 'winter',
	Surveying: 'winter',
	Tiptoeing: 'winter',
	Watching: 'winter',
	Yawning: 'winter',

	// ---- rainy: rain, mist, frogs, wading, anything wet ----
	Croaking: 'rainy',
	Diving: 'rainy',
	Drinking: 'rainy',
	Drizzling: 'rainy',
	Floating: 'rainy',
	Lapping: 'rainy',
	Misting: 'rainy',
	Monsooning: 'rainy',
	Quacking: 'rainy',
	Raining: 'rainy',
	Shaking: 'rainy',
	Slithering: 'rainy',
	Splashing: 'rainy',
	Thundering: 'rainy',
	Waddling: 'rainy',
	Wading: 'rainy',
};

/** The verbs in the order they are declared above. */
export const RESPONDING_VERBS: readonly string[] = Object.keys(VERB_SEASONS);

/**
 * Base colour per season. These are the hues the gloss sweeps across: a fresh
 * green for spring, a sunny gold for summer, a rust orange for autumn, an icy
 * cyan for winter and a rain blue for the wet season. They are deliberately
 * spread across the colour wheel so two seasons never read as the same word.
 */
export const SEASON_COLORS: Readonly<Record<Season, string>> = {
	spring: '#51cf66',
	summer: '#fcc419',
	autumn: '#fd7e14',
	winter: '#66d9e8',
	rainy: '#339af0',
};

/** The season a verb belongs to, falling back to spring for unknown verbs. */
export function getVerbSeason(verb: string): Season {
	return VERB_SEASONS[verb] ?? 'spring';
}

/** The base colour a verb is drawn in: the colour of its season. */
export function getVerbColor(verb: string): string {
	return SEASON_COLORS[getVerbSeason(verb)];
}

/**
 * Pick one of the season colours at random.
 *
 * Used for `Compacting`, which is not one of the seasonal verbs and so has no
 * season of its own — it borrows one, re-rolled each time a compaction begins.
 */
export function randomSeasonColor(): string {
	const colors = Object.values(SEASON_COLORS);
	return colors[Math.floor(Math.random() * colors.length)]!;
}
