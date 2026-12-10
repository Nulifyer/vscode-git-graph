import type { GitCommit } from '../types';

/* Theme palette */

/**
 * Theme colours (without the `--vscode-` prefix) offered as lane colours, in the order they are used. The colour of the current
 * branch comes first, then the lane colours a theme has chosen for the Source Control Graph, and then one colour for each role
 * in a fixed order (blue, yellow, green, red, magenta, cyan, orange), so that every theme leads with the same roles. The
 * terminal's colours for the same roles come last, as they are only needed when they differ from the chart colours.
 */
export const GRAPH_THEME_TOKENS: readonly string[] = [
	'scmGraph-historyItemRefColor',
	'scmGraph-foreground1', 'scmGraph-foreground2', 'scmGraph-foreground3', 'scmGraph-foreground4', 'scmGraph-foreground5',
	'charts-blue', 'charts-yellow', 'charts-green', 'charts-red', 'charts-purple', 'terminal-ansiCyan', 'charts-orange',
	'terminal-ansiBlue', 'terminal-ansiYellow', 'terminal-ansiGreen', 'terminal-ansiRed', 'terminal-ansiMagenta'
];

/** The fewest lane colours a theme palette has. Colours are only invented for a theme that offers fewer. */
export const GRAPH_THEME_MIN_COLOURS = 4;

// Visual Studio Code's own scmGraph.foreground1-5. One that a theme has not changed is unrelated to the theme, so it is skipped.
const DEFAULT_SCM_GRAPH_COLOURS = ['#ffb000', '#dc267f', '#994f00', '#40b0a6', '#b66dff'];

const MIN_LANE_CONTRAST = 4.5; // Lanes need 3:1 (WCAG 2.1 graphical objects), but 4.5:1 also lets a filled label use the background as its text colour
const MIN_TEXT_CONTRAST = 4.5; // WCAG 2.1 text
const MIN_CHROMA = 0.04; // Less saturated colours have no usable hue
// OKLab distance below which two theme colours count as the same colour. A difference of about 0.02 is only just noticeable,
// and themes deliberately use neighbours 0.05 apart (Gruvbox's green and aqua), so only colours closer than that are merged.
const SAME_COLOUR_DISTANCE = 0.035;
const IDENTICAL_DISTANCE = 0.01; // Below this, two theme colours cannot be told apart at all

type Rgb = readonly [number, number, number];
interface Oklch { readonly l: number; readonly c: number; readonly h: number }

/**
 * Parse a HEX, rgb() or rgba() colour, as used by Visual Studio Code theme variables and `git-graphity.graph.colours`.
 * @param colour The colour to parse.
 * @param background The colour that a translucent colour is drawn on.
 * @returns The opaque colour, or NULL if it could not be parsed.
 */
function parseColour(colour: string, background: Rgb = [0, 0, 0]): Rgb | null {
	let match: RegExpMatchArray | null, channels: number[], alpha = 1;
	if ((match = colour.match(/^\s*#([0-9a-f]{6})([0-9a-f]{2})?\s*$/i)) !== null) {
		channels = [0, 2, 4].map((i) => parseInt(match![1].substring(i, i + 2), 16));
		if (match[2]) alpha = parseInt(match[2], 16) / 255;
	} else if ((match = colour.match(/^\s*rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)\s*$/)) !== null) {
		channels = [1, 2, 3].map((i) => Math.min(255, parseFloat(match![i])));
		if (match[4]) alpha = Math.min(1, parseFloat(match[4]));
	} else {
		return null;
	}
	return [0, 1, 2].map((i) => Math.round(channels[i] * alpha + background[i] * (1 - alpha))) as unknown as Rgb;
}

function toHex(colour: Rgb) {
	return '#' + colour.map((channel) => channel.toString(16).padStart(2, '0')).join('');
}

function toLinear(channel: number) {
	channel /= 255;
	return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function contrast(a: Rgb, b: Rgb) {
	const luminance = (colour: Rgb) => 0.2126 * toLinear(colour[0]) + 0.7152 * toLinear(colour[1]) + 0.0722 * toLinear(colour[2]);
	const la = luminance(a), lb = luminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function toOklch(colour: Rgb): Oklch {
	const r = toLinear(colour[0]), g = toLinear(colour[1]), b = toLinear(colour[2]);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const x = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, y = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
	return { l: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, c: Math.hypot(x, y), h: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360 };
}

/** Convert to sRGB, reducing the chroma until the colour can be displayed. */
function fromOklch(colour: Oklch): Rgb {
	for (let chroma = colour.c; ; chroma *= 0.94) {
		const x = chroma * Math.cos(colour.h * Math.PI / 180), y = chroma * Math.sin(colour.h * Math.PI / 180);
		const l = (colour.l + 0.3963377774 * x + 0.2158037573 * y) ** 3, m = (colour.l - 0.1055613458 * x - 0.0638541728 * y) ** 3, s = (colour.l - 0.0894841775 * x - 1.2914855480 * y) ** 3;
		const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
		if (chroma < 0.005 || linear.every((channel) => channel > -0.001 && channel < 1.001)) {
			return linear.map((channel) => {
				channel = Math.min(1, Math.max(0, channel));
				return Math.round(255 * (channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055));
			}) as unknown as Rgb;
		}
	}
}

/** Move a colour's lightness away from the background until it reaches the minimum lane contrast. */
function withLaneContrast(colour: Oklch, background: Rgb): Oklch {
	const step = toOklch(background).l < 0.6 ? 0.02 : -0.02;
	let l = colour.l;
	while (contrast(fromOklch({ ...colour, l }), background) < MIN_LANE_CONTRAST && l + step > 0 && l + step < 1) l += step;
	return toOklch(fromOklch({ ...colour, l }));
}

function distance(a: Oklch, b: Oklch) {
	const radians = (colour: Oklch) => colour.h * Math.PI / 180;
	return Math.hypot(a.l - b.l, a.c * Math.cos(radians(a)) - b.c * Math.cos(radians(b)), a.c * Math.sin(radians(a)) - b.c * Math.sin(radians(b)));
}

/**
 * Read the lane colours a theme offers.
 * @param read Reads a theme colour variable, given its name without the `--vscode-` prefix.
 * @returns The colours in the order of GRAPH_THEME_TOKENS. Unset colours are empty.
 */
export function graphThemeCandidates(read: (token: string) => string) {
	return GRAPH_THEME_TOKENS.map((token) => (read(token) ?? '').trim()).filter((colour, i) => colour.toLowerCase() !== DEFAULT_SCM_GRAPH_COLOURS[i - 1]);
}

/**
 * Derive a lane palette from the colours of a theme. Each theme colour is lightened or darkened until it is visible on the
 * background, and is kept unless it has no hue or is practically the same as a colour already kept. The palette is as large
 * as the theme allows, up to the limit, beyond which the colours most like another are left out. Nothing is added to a
 * theme that offers enough colours. A theme that offers too few first gets back its colours that were merged with another,
 * and only then hues of its own typical lightness that are no more saturated than its most saturated colour.
 * @param candidates The theme's colours, in order of preference.
 * @param background The background that lanes are drawn on.
 * @param limit The most colours to return.
 * @returns Between GRAPH_THEME_MIN_COLOURS and `limit` HEX colours, theme colours first.
 */
export function graphThemePalette(candidates: readonly string[], background: string, limit: number) {
	const count = Math.min(limit, GRAPH_THEME_MIN_COLOURS);
	const backdrop = parseColour(background) ?? [0, 0, 0], dark = toOklch(backdrop).l < 0.6;
	const palette: Oklch[] = [];
	const separation = (colour: Oklch) => Math.min(...palette.map((other) => distance(colour, other)));

	const merged: Oklch[] = [];
	for (const candidate of candidates) {
		const rgb = parseColour(candidate, backdrop);
		if (rgb === null) continue;
		const colour = withLaneContrast(toOklch(rgb), backdrop);
		if (colour.c < MIN_CHROMA) continue;
		if (separation(colour) >= SAME_COLOUR_DISTANCE) palette.push(colour); else merged.push(colour);
	}
	while (palette.length > limit) {
		// The theme offers more colours than can be used. Of the two that are most alike, drop the one the theme lists later.
		let drop = 1, closest = Infinity;
		for (let i = 1; i < palette.length; i++) {
			for (let j = 0; j < i; j++) {
				if (distance(palette[i], palette[j]) < closest) { closest = distance(palette[i], palette[j]); drop = i; }
			}
		}
		palette.splice(drop, 1);
	}
	for (const colour of merged) {
		if (palette.length < count && separation(colour) >= IDENTICAL_DISTANCE) palette.push(colour);
	}

	const median = (values: number[], fallback: number) => values.length > 0 ? values.sort((a, b) => a - b)[values.length >> 1] : fallback;
	// Invented colours take the theme's typical lightness and saturation, so none is brighter or more saturated than the theme's own
	const lightness = median(palette.map((colour) => colour.l), dark ? 0.74 : 0.52), chroma = median(palette.map((colour) => colour.c), 0.13);
	const tried: number[] = [];
	while (palette.length < count) {
		// Take the middle of the widest gap between the hues in use
		const hues = [...palette.map((colour) => colour.h), ...tried].sort((a, b) => a - b);
		let hue = 250, widest = 0;
		hues.forEach((from, i) => {
			const gap = i + 1 < hues.length ? hues[i + 1] - from : hues[0] + 360 - from;
			if (gap > widest) { widest = gap; hue = (from + gap / 2) % 360; }
		});
		tried.push(hue);
		const colour = withLaneContrast({ l: lightness, c: chroma, h: hue }, backdrop);
		if (separation(colour) >= SAME_COLOUR_DISTANCE || tried.length > 3 * count) palette.push(colour); // Give up on distinct colours if the gaps left are too narrow
	}
	return palette.map((colour) => toHex(fromOklch(colour)));
}

/**
 * Choose the text colour for a label filled with a lane colour.
 * @param colour The lane colour.
 * @param background The editor background, which is preferred.
 * @param foreground The editor foreground.
 * @returns The first of the editor background, the editor foreground, black and white that is readable on the lane colour.
 */
export function graphLabelTextColour(colour: string, background: string, foreground: string) {
	const backdrop = parseColour(background) ?? [0, 0, 0], fill = parseColour(colour, backdrop);
	if (fill === null) return background;
	return [background, foreground, '#000000', '#ffffff'].find((option) => {
		const text = parseColour(option, fill);
		return text !== null && contrast(text, fill) >= MIN_TEXT_CONTRAST;
	}) ?? '#000000';
}


/* Lane colour assignment */

// Branches that a repository's history is usually built around, when no remote identifies its default branch.
const TRUNK_BRANCH_NAMES = ['main', 'master', 'trunk', 'develop'];

export interface LaneColourKey {
	/** The text that the lane's colour is derived from. */
	readonly key: string;
	/** Whether the lane carries the repository's default branch: 2 if a remote's HEAD says so, 1 if its name suggests so, or else 0. */
	readonly trunk: 0 | 1 | 2;
	/** Whether a branch points at the lane, so the key is the name of a branch. */
	readonly named: boolean;
}

export interface LaneColourRequest extends LaneColourKey {
	/** The first row the lane occupies. */
	readonly start: number;
	/** The last row the lane occupies. */
	readonly end: number;
	/** The column the lane is drawn in on each row from its first. The last column is used for any remaining rows. */
	readonly columns?: readonly number[];
	/** The colour of a pinned lane, which is not derived from the key. */
	readonly fixed?: number;
}

/**
 * Choose the text that a lane's colour is derived from, so that the colour depends on what the lane is, not on where it is drawn.
 * A lane is named by the default branch if it carries one (the branch at a remote's HEAD, or otherwise a conventional name),
 * or else by the branch nearest its tip. A branch and its remote-tracking branches share a name.
 * @param commits The loaded commits.
 * @param rows The indexes of the commits on the lane, from its tip downwards.
 * @param fallback The key for a lane that no branch points at.
 */
export function laneColourKey(commits: readonly GitCommit[], rows: readonly number[], fallback: string): LaneColourKey {
	type Remote = GitCommit['remotes'][number];
	const isRemoteHead = (remote: Remote) => remote.remote !== null && remote.name === remote.remote + '/HEAD';
	const branchNames = (remotes: readonly Remote[]) => remotes.filter((remote) => !isRemoteHead(remote)).map((remote) => remote.remote !== null ? remote.name.substring(remote.remote.length + 1) : remote.name).sort();
	let nearest: string | null = null, conventional: string | null = null;
	for (const row of rows) {
		const commit = commits[row];
		if (commit.heads.length === 0 && commit.remotes.length === 0) continue;
		const names = [...[...commit.heads].sort(), ...branchNames(commit.remotes)];
		if (names.length === 0) continue;
		const known = names.find((name) => TRUNK_BRANCH_NAMES.includes(name)) ?? null;
		const remoteHead = commit.remotes.find(isRemoteHead);
		if (remoteHead) return { key: known ?? branchNames(commit.remotes.filter((remote) => remote.remote === remoteHead.remote))[0] ?? names[0], trunk: 2, named: true };
		if (nearest === null) nearest = names[0];
		if (conventional === null) conventional = known;
	}
	return conventional !== null ? { key: conventional, trunk: 1, named: true } : { key: nearest ?? fallback, trunk: 0, named: nearest !== null };
}

/** FNV-1a hash of a lane's key. */
function hashKey(key: string) {
	let hash = 0x811c9dc5;
	for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
	return hash >>> 0;
}

// OKLab distance that the colours of lanes drawn beside each other must keep. As neighbouring lines, Gruvbox's yellow and green
// (0.075 apart) are easy to tell apart, while its yellow and orange (0.069), blue and aqua (0.055) and green and aqua (0.051) are not.
export const NEIGHBOUR_COLOUR_DISTANCE = 0.07;
const NEIGHBOUR_COLUMNS = 2; // Lanes this many columns apart or fewer are neighbours on the rows they share
const PREFERRED_COLOURS = 3; // A named branch prefers one of this many colours that follow the first

/**
 * Assign each lane a colour. A lane carrying the default branch uses the first colour, which is the theme's colour for the
 * current branch. A lane that a branch points at prefers one of the next few colours, chosen by its name, so that a branch
 * tends to keep its colour as commits are added, filtered or paged, and the graph leads with the first colours of the palette.
 * It only gives that colour up when a lane sharing rows with it has the same colour, or a lane drawn beside it has a similar
 * one. It, like a lane that no branch points at, then takes the first colour in palette order that suits its neighbours, or
 * failing that the colour least like theirs. Pinned lanes keep their fixed colour, and they and default branches are coloured
 * first, so neither gives way to others.
 * @param lanes The lanes, in order of their first row.
 * @param palette The colours available, in the order they are preferred.
 * @returns The index of each lane's colour.
 */
export function assignLaneColours(lanes: readonly LaneColourRequest[], palette: readonly string[]) {
	const count = palette.length, colours: number[] = new Array(lanes.length).fill(0);
	if (count < 2) return colours;
	const parsed = palette.map((colour) => { const rgb = parseColour(colour); return rgb !== null ? toOklch(rgb) : null; });
	// A colour that is not understood is assumed to differ from every other
	const apart = parsed.map((a, i) => parsed.map((b, j) => i === j ? 0 : a === null || b === null ? Infinity : distance(a, b)));

	// Pinned lanes, then the default branch that a remote identifies, then branches with a conventional name, are coloured before others
	const rank = (lane: LaneColourRequest) => lane.fixed !== undefined ? 3 : lane.trunk;
	const columnAt = (lane: LaneColourRequest, row: number) => lane.columns !== undefined && lane.columns.length > 0 ? lane.columns[Math.min(row - lane.start, lane.columns.length - 1)] : NaN;

	// A graph can have tens of lanes side by side over thousands of rows, so each row keeps the colours of its coloured lanes as bits,
	// and its coloured lanes by whole column, instead of a list of lanes that every lane sharing the row would read in full.
	const rows = lanes.reduce((last, lane) => Math.max(last, lane.end + 1), 0), words = Math.ceil(count / 32);
	const rowColours = new Uint32Array(rows * words), rowReserved = new Uint32Array(rows * words);
	const rowColumns: (Map<number, number[]> | undefined)[] = new Array(rows);
	const colourLane = (i: number, colour: number) => {
		colours[i] = colour;
		const lane = lanes[i], reserves = rank(lane) > 0, word = colour >> 5, bit = 1 << (colour & 31);
		for (let row = Math.max(lane.start, 0); row <= lane.end; row++) {
			rowColours[row * words + word] |= bit;
			if (reserves) rowReserved[row * words + word] |= bit;
			const column = columnAt(lane, row);
			if (Number.isFinite(column)) {
				const columns = rowColumns[row] ??= new Map<number, number[]>(), key = Math.floor(column), list = columns.get(key);
				if (list) list.push(i); else columns.set(key, [i]);
			}
		}
	};
	/** Find the colours of the coloured lanes that share rows with a lane, of those that are pinned or a default branch, and of those drawn beside it. */
	const survey = (lane: LaneColourRequest) => {
		const takenBits = new Uint32Array(words), reservedBits = new Uint32Array(words), beside = new Set<number>();
		for (let row = Math.max(lane.start, 0); row <= lane.end && row < rows; row++) {
			for (let word = 0; word < words; word++) {
				takenBits[word] |= rowColours[row * words + word];
				reservedBits[word] |= rowReserved[row * words + word];
			}
			const column = columnAt(lane, row), columns = rowColumns[row];
			if (columns === undefined || !Number.isFinite(column)) continue;
			// A lane within NEIGHBOUR_COLUMNS of this column is in one of the whole columns around it
			for (let key = Math.floor(column - NEIGHBOUR_COLUMNS); key <= Math.floor(column + NEIGHBOUR_COLUMNS); key++) {
				for (const other of columns.get(key) ?? []) {
					if (Math.abs(column - columnAt(lanes[other], row)) <= NEIGHBOUR_COLUMNS) beside.add(colours[other]);
				}
			}
		}
		const taken = new Set<number>(), reserved = new Set<number>();
		for (let colour = 0; colour < count; colour++) {
			if (takenBits[colour >> 5] & (1 << (colour & 31))) taken.add(colour);
			if (reservedBits[colour >> 5] & (1 << (colour & 31))) reserved.add(colour);
		}
		return { taken, reserved, beside };
	};

	for (let pass = 3; pass > 0; pass--) {
		lanes.forEach((lane, i) => {
			if (rank(lane) !== pass) return;
			let colour = lane.fixed !== undefined ? lane.fixed % count : 0;
			if (lane.fixed === undefined) {
				const taken = survey(lane).taken;
				for (let tries = 1; tries < count && taken.has(colour); tries++) colour = (colour + 1) % count;
			}
			colourLane(i, colour);
		});
	}

	const order = Array.from({ length: count }, (_, i) => (i + 1) % count); // The first colour is the default branch's, so other lanes try it last
	const lastUsedBy: number[] = new Array(count).fill(-1);
	lanes.forEach((lane, i) => {
		if (rank(lane) > 0) return;
		const { taken, reserved, beside } = survey(lane);
		const clearance = (colour: number) => Math.min(Infinity, ...[...beside].map((other) => apart[colour][other]));
		const suits = (colour: number) => !taken.has(colour) && clearance(colour) >= NEIGHBOUR_COLOUR_DISTANCE;
		const preferred = 1 + hashKey(lane.key) % Math.min(PREFERRED_COLOURS, count - 1);
		let colour = lane.named && suits(preferred) ? preferred : order.find(suits) ?? -1;
		if (colour < 0) {
			// No colour suits every neighbour. Take the unused colour least like the neighbours', or any colour if more lanes share these rows
			// than there are colours. Of equally good colours, leave those of pinned lanes and default branches to them, and reuse the one
			// given out longest ago, as its lane is likely the furthest away.
			const unused = order.filter((candidate) => !taken.has(candidate)), options = unused.length > 0 ? unused : order;
			const score = (candidate: number) => [clearance(candidate), reserved.has(candidate) ? 0 : 1, -lastUsedBy[candidate]];
			colour = options[0];
			for (const candidate of options) {
				const a = score(candidate), b = score(colour), differs = a.findIndex((value, part) => value !== b[part]);
				if (differs > -1 && a[differs] > b[differs]) colour = candidate;
			}
		}
		colourLane(i, colour);
		lastUsedBy[colour] = i;
	});
	return colours;
}
