import type {ToolCallEntry, ToolCallStatus} from '../types';
import {diffCountsFor} from './toolCallDiff';
import {STATUS_DONE, STATUS_FAILED, STATUS_RUNNING} from '../theme';

/**
 * View model for one bullet row in a ToolCallMessage. Raw tool names are
 * never shown: every bullet is a status-coloured dot + verb + target +
 * optional stats. Status is carried entirely by the dot's colour, so the text
 * stays neutral and red/green never appear anywhere but the dot and a diff.
 */
export interface BulletView {
	/** Stable key (the call id, or `<callId>#<url>` for get_web_page). */
	key: string;
	/** Underlying call ids, in order. */
	callIds: string[];
	status: ToolCallStatus;
	verb: string;
	/** Display target: path | fileName | query | command | pattern | link. */
	target: string;
	/** Full URL when the target is a link (used for OSC 8 + the real request). */
	link?: string;
	/** Preformatted stats suffix, e.g. '· 10 lines', '· +12 −3', '· 8 results'. */
	stats?: string;
	/** Structured edit counts, rendered with the diff added/removed colours. */
	diffStats?: {added: number; removed: number};
	/** True when the call has a diff (write/edit). */
	hasDiff: boolean;
	/** Call ids rendered as diff viewers under this bullet. */
	diffCallIds: string[];
	/** True for shell bullets: clicking expands the full command below. */
	expandable: boolean;
	/**
	 * How the target text should reach the terminal: `'literal'` for shell
	 * commands, paths and globs (markdown characters stay literal), or
	 * `'inline'` for prose-ish text (search queries, subagent prompts) that
	 * should render bold/code spans.
	 */
	targetKind: 'literal' | 'inline';
	/** Error text for a failed call (shown when expanded). */
	error?: string;
	/**
	 * Left indent of this bullet's rows. Indent marks a child of a root: a
	 * batch with a `■ N tools` root indents its bullets; a single-call batch
	 * (no root, including one multi-URL call expanding to several bullets)
	 * renders them unindented at column 0.
	 */
	indent: number;
}

/** Status colour of a bullet dot. Yellow also covers "awaiting permission". */
export function statusColor(status: ToolCallStatus): string {
	if (status === 'done') return STATUS_DONE;
	if (status === 'failed') return STATUS_FAILED;
	return STATUS_RUNNING;
}

/** ANSI SGR codes for a slow blink. Ink has no `blink` prop. */
const BLINK_ON = '\u001b[5m';
const BLINK_OFF = '\u001b[25m';

/**
 * Glyph for one tool-call bullet. A running call blinks yellow; settled calls
 * stay static. The batch root glyph is deliberately not affected.
 */
export function bulletGlyph(status: ToolCallStatus): string {
	return status === 'running' ? `${BLINK_ON}●${BLINK_OFF}` : '●';
}

// ---------- row geometry (must match BulletRow in ToolCallMessage) ----------

/** Indent of a child bullet under its batch root. */
export const BULLET_INDENT = 2;
/** Width of the `●` glyph. */
export const BULLET_GLYPH_WIDTH = 1;
/** Space between the glyph and the verb. */
export const BULLET_GLYPH_GAP = 1;
/** Spaces between the verb and the target. */
export const BULLET_VERB_GAP = 2;
/** Separator before the stats suffix (` · `). */
export const BULLET_STATS_GAP = 3;

/**
 * Display columns available for a bullet's target text within `rowWidth`
 * (the full row width, indent included).
 */
export function bulletTargetMax(bullet: BulletView, rowWidth: number): number {
	const stats = bullet.stats ?? '';
	const reserved =
		bullet.indent +
		BULLET_GLYPH_WIDTH +
		BULLET_GLYPH_GAP +
		bullet.verb.length +
		BULLET_VERB_GAP +
		(stats.length > 0 ? BULLET_STATS_GAP + stats.length : 0);
	return Math.max(1, rowWidth - reserved);
}

const VERBS: Record<string, string> = {
	write: 'writing',
	edit: 'editing',
	read: 'reading',
	delete: 'deleting',
	list: 'listing',
	mkdir: 'creating',
	glob: 'finding',
	grep: 'searching',
	shell: 'running',
	kill_shell: 'killing',
	web_search: 'searching the web',
	get_web_page: 'opening',
	write_notes: 'saving note',
	edit_notes: 'editing note',
	read_notes: 'reading note',
	list_notes: 'listing notes',
	delete_notes: 'deleting note',
	add_content_to_memory: 'updating memory',
	addSkill: 'adding skill',
	sub_agent: 'spawning subagent',
	view_image: 'viewing',
};

function firstStringArg(args: Record<string, unknown>): string | undefined {
	for (const value of Object.values(args)) {
		if (typeof value === 'string' && value.length > 0) return value;
	}
	return undefined;
}

/**
 * Target of an addSkill bullet: the skill name followed by the SKILL.md path
 * the tool writes to, mirroring writeSkill's tier choice — `~` for the global
 * tier, a cwd-relative path for the project tier.
 */
function addSkillTarget(args: Record<string, unknown>): string {
	const name = typeof args['name'] === 'string' ? (args['name'] as string) : '';
	const dir =
		args['isGlobal'] === true ? '~/.babypanda/skills' : '.babypanda/skills';
	const filePath = `${dir}/${name}/SKILL.md`;
	return oneLine(name.length > 0 ? `${name} ${filePath}` : filePath);
}

/**
 * Target of a subagent bullet: its name, its purpose, then the prompt. The
 * name is what the view selector shows, so it leads; the prompt is the part
 * the user needs to recognise the work being delegated.
 */
function subAgentTarget(args: Record<string, unknown>): string {
	const name =
		typeof args['subagentName'] === 'string' &&
		args['subagentName'].trim().length > 0
			? (args['subagentName'] as string)
			: 'subagent';
	const purpose =
		typeof args['purpose'] === 'string'
			? (args['purpose'] as string)
			: 'subagent';
	const prompt =
		typeof args['prompt'] === 'string' ? (args['prompt'] as string) : '';
	const head = purpose === name ? name : `${name} · ${purpose}`;
	return oneLine(prompt.length > 0 ? `${head} · ${prompt}` : head);
}

/** Collapse any whitespace run (including newlines) to one line. */
function oneLine(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** The most relevant argument to display as the bullet target. */
export function bulletTarget(args: Record<string, unknown>): string {
	for (const key of [
		'path',
		'fileName',
		'query',
		'command',
		'pattern',
		'processId',
	] as const) {
		const value = args[key];
		if (typeof value === 'string' && value.length > 0) return oneLine(value);
	}
	const url = args['url'];
	if (typeof url === 'string' && url.length > 0) return url.replace(/\s+/g, '');
	if (Array.isArray(url) && typeof url[0] === 'string')
		return url[0].replace(/\s+/g, '');
	const fallback = firstStringArg(args);
	return fallback === undefined ? '' : oneLine(fallback);
}

/**
 * Real edit counts for the coloured bullet suffix. `before` only arrives with
 * the result, and a failed edit may not have changed the file at all.
 */
function bulletDiffStats(
	call: ToolCallEntry,
): {added: number; removed: number} | undefined {
	if (
		call.name !== 'edit' ||
		call.status !== 'done' ||
		call.before === undefined
	) {
		return undefined;
	}
	return diffCountsFor(call);
}

/**
 * Stats suffix for one call. `edit` uses the real added/removed from the
 * before/after diff rather than `call.stats`, which counts the lines of the
 * raw old_str/new_str and over-reports whenever the model includes context
 * lines to pin the match.
 */
function formatStats(
	name: string,
	call: ToolCallEntry,
	diffStats?: {added: number; removed: number},
): string | undefined {
	if (name === 'write') {
		const lines = call.stats?.lines;
		return lines !== undefined
			? `· ${lines} line${lines === 1 ? '' : 's'}`
			: undefined;
	}
	if (name === 'edit') {
		return diffStats === undefined
			? undefined
			: `· +${diffStats.added} −${diffStats.removed}`;
	}
	const stats = call.stats;
	if (stats == null) return undefined;
	if (stats.matches !== undefined)
		return `· ${stats.matches} result${stats.matches === 1 ? '' : 's'}`;
	if (stats.results !== undefined)
		return `· ${stats.results} result${stats.results === 1 ? '' : 's'}`;
	if (stats.lines !== undefined)
		return `· ${stats.lines} line${stats.lines === 1 ? '' : 's'}`;
	return undefined;
}

function isFileMutation(name: string): boolean {
	return name === 'write' || name === 'edit';
}

/**
 * Builds the bullet list for a batch: exactly one bullet per tool call.
 *
 * `get_web_page` is the one exception — a single call can request several
 * URLs, and one dot cannot show several outcomes, so it expands to one bullet
 * per requested URL.
 */
export function buildBullets(calls: ToolCallEntry[]): BulletView[] {
	const bullets: BulletView[] = [];
	// matches the layout's hasRoot rule: a batch of one call has no root, so
	// its bullets sit at column 0 instead of indenting under nothing
	const indent = calls.length > 1 ? BULLET_INDENT : 0;

	for (const call of calls) {
		if (call.name === 'get_web_page') {
			const urls = Array.isArray(call.arguments['url'])
				? (call.arguments['url'] as unknown[]).filter(
						(item): item is string => typeof item === 'string',
					)
				: [];
			for (const rawUrl of urls) {
				const url = rawUrl.replace(/\s+/g, '');
				const page = call.pages?.find(entry => entry.url === rawUrl);
				const status: ToolCallStatus = page
					? page.success
						? 'done'
						: 'failed'
					: call.status === 'running'
						? 'running'
						: call.status;
				bullets.push({
					key: `${call.id}#${url}`,
					callIds: [call.id],
					status,
					verb: VERBS['get_web_page'] ?? 'opening',
					target: url,
					targetKind: 'literal',
					link: url,
					stats: formatStats(call.name, call),
					hasDiff: false,
					diffCallIds: [],
					expandable: false,
					error: page?.error ?? (status === 'failed' ? call.error : undefined),
					indent,
				});
			}
			continue;
		}

		const diffStats = bulletDiffStats(call);
		const isProse = call.name === 'web_search' || call.name === 'sub_agent';
		const target =
			call.name === 'web_search'
				? `"${bulletTarget(call.arguments)}"`
				: call.name === 'addSkill'
					? addSkillTarget(call.arguments)
					: call.name === 'sub_agent'
						? subAgentTarget(call.arguments)
						: bulletTarget(call.arguments);
		bullets.push({
			key: call.id,
			callIds: [call.id],
			status: call.status,
			verb: VERBS[call.name] ?? 'calling',
			target,
			targetKind: isProse ? 'inline' : 'literal',
			stats: formatStats(call.name, call, diffStats),
			diffStats,
			hasDiff: isFileMutation(call.name),
			diffCallIds: isFileMutation(call.name) ? [call.id] : [],
			expandable: call.name === 'shell' || call.name === 'sub_agent',
			error: call.error,
			indent,
		});
	}

	return bullets;
}

/** Aggregate status of a batch: any running wins, then any failed. */
export function combineStatus(statuses: ToolCallStatus[]): ToolCallStatus {
	if (statuses.some(status => status === 'running')) return 'running';
	if (statuses.some(status => status === 'failed')) return 'failed';
	return 'done';
}
