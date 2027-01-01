/**
 * Colour tokens for the terminal UI.
 *
 * Red and green are reserved for exactly three meanings: tool-call status (the
 * bullet dot), diff information, and error text. Everywhere else uses
 * neutrals, so a green or red pixel always answers "did this succeed?", "was
 * this line added?" or "did this fail?".
 *
 * The clipboard toast deliberately keeps its own lighter palette and is not
 * defined here.
 */

/** Tool-call status. Yellow also covers "waiting for permission". */
export const STATUS_RUNNING = '#ffe100';
export const STATUS_DONE = '#73bc59';
export const STATUS_FAILED = '#d65851';

/** Error stream text: a permanent failure rendered as its own message. */
export const ERROR_TEXT = '#d65851';


/**
 * Polished chrome for the responding verb: a silver mirror gradient spread
 * across the word, from a dim edge through a bright highlight and back. The
 * stops are sampled evenly by character index, blending between neighbours.
 */
export const CHROME_STOPS = ['#7d8590', '#c9d1d9', '#eef2f6', '#8b949e', '#b8c2cc'];

/** Cool ice blue that tints the glint's rim between the mirror and the peak. */
export const GLINT_ICE = '#cfe8ff';

/** White-hot centre of the glint at its exact peak. */
export const GLINT_WHITE = '#ffffff';

/** Primary text: tool verbs, prompt cursor, skill glyph, menu titles. */
export const TEXT_WHITE = '#ffffff';

/** Assistant message glyph. */
export const ASSISTANT_GLYPH = '#7e7474';

/** Horizontal rules above and below the prompt box and around user messages. */
export const RULE_COLOR = '#555555';

/**
 * Diff information. The backgrounds are the status colours pre-blended into
 * dark tints: chalk silently discards the alpha channel of an 8-digit hex, so
 * "transparent" has to be baked in. The blends below are the user-chosen
 * tints (a 25% blend was still too subtle on the target display).
 */
export const DIFF_ADDED_TEXT = STATUS_DONE;
export const DIFF_REMOVED_TEXT = STATUS_FAILED;
export const DIFF_ADDED_BACKGROUND = '#182819';
export const DIFF_REMOVED_BACKGROUND = '#271617';

/**
 * Slash-menu accents. This is the one place a hue is used outside the status
 * palette: a menu row has two halves that must read differently at a glance —
 * the name you type and the sentence explaining it — and a neutral pair does
 * not separate them.
 */

/** Slash-menu command or skill name. */
export const MENU_COMMAND = '#6cb6ff';

/** Slash-menu description, the explanatory half of the row. */
export const MENU_DESCRIPTION = '#9a9a9a';

/** Full-width tint behind the highlighted slash-menu row. */
export const MENU_ROW_HIGHLIGHT = '#1b2836';

/**
 * Border of the permission prompt. It is the one modal surface in the UI — the
 * only thing that takes the keyboard away from the prompt box — so it is drawn
 * as a box rather than a rule, and in the accent hue rather than the neutral
 * rule colour.
 */
export const PERMISSION_BORDER = '#4f7fb5';
