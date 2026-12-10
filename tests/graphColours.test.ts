import { GRAPH_THEME_MIN_COLOURS, GRAPH_THEME_TOKENS, LaneColourRequest, assignLaneColours, graphLabelTextColour, graphThemeCandidates, graphThemePalette, laneColourKey } from '../src/utils/graphColours';
import type { GitCommit } from '../src/types';

const channels = (colour: string) => [1, 3, 5].map((i) => parseInt(colour.substring(i, i + 2), 16));
const luminance = (colour: string) => {
	const [r, g, b] = channels(colour).map((channel) => channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

describe('Graph theme palette', () => {
	const scmGraphDefaults = { 'scmGraph-foreground1': '#FFB000', 'scmGraph-foreground2': '#DC267F', 'scmGraph-foreground3': '#994F00', 'scmGraph-foreground4': '#40B0A6', 'scmGraph-foreground5': '#B66DFF' };
	// Colours published by Visual Studio Code 1.149 for these themes
	const themes: { [name: string]: { background: string; foreground: string; tokens: { [token: string]: string } } } = {
		'Dark Modern': { background: '#1f1f1f', foreground: '#cccccc', tokens: { ...scmGraphDefaults, 'scmGraph-historyItemRefColor': '#59a4f9', 'charts-blue': '#59a4f9', 'charts-red': '#f14c4c', 'charts-green': '#89d185', 'charts-yellow': '#cca700', 'charts-purple': '#b180d7', 'charts-orange': '#d18616', 'terminal-ansiRed': '#cd3131', 'terminal-ansiGreen': '#0dbc79', 'terminal-ansiYellow': '#e5e510', 'terminal-ansiBlue': '#2472c8', 'terminal-ansiMagenta': '#bc3fbc', 'terminal-ansiCyan': '#11a8cd' } },
		'Light Modern': { background: '#ffffff', foreground: '#3b3b3b', tokens: { ...scmGraphDefaults, 'scmGraph-historyItemRefColor': '#0063d3', 'charts-blue': '#0063d3', 'charts-red': '#e51400', 'charts-green': '#388a34', 'charts-yellow': '#bf8803', 'charts-purple': '#652d90', 'charts-orange': '#d18616', 'terminal-ansiRed': '#cd3131', 'terminal-ansiGreen': '#107c10', 'terminal-ansiYellow': '#949800', 'terminal-ansiBlue': '#0451a5', 'terminal-ansiMagenta': '#bc05bc', 'terminal-ansiCyan': '#0598bc' } },
		'High Contrast': { background: '#000000', foreground: '#ffffff', tokens: { ...scmGraphDefaults, 'scmGraph-historyItemRefColor': '#59a4f9', 'charts-blue': '#59a4f9', 'charts-red': '#f48771', 'charts-green': '#89d185', 'charts-yellow': '#ffd370', 'charts-purple': '#b180d7', 'charts-orange': '#ab5a00', 'terminal-ansiRed': '#cd0000', 'terminal-ansiGreen': '#00cd00', 'terminal-ansiYellow': '#cdcd00', 'terminal-ansiBlue': '#0000ee', 'terminal-ansiMagenta': '#cd00cd', 'terminal-ansiCyan': '#00cdcd' } },
		'High Contrast Light': { background: '#ffffff', foreground: '#292929', tokens: { ...scmGraphDefaults, 'scmGraph-historyItemRefColor': '#0063d3', 'charts-blue': '#0063d3', 'charts-red': '#b5200d', 'charts-green': '#374e06', 'charts-yellow': '#895503', 'charts-purple': '#652d90', 'charts-orange': '#0f4a85', 'terminal-ansiRed': '#cd3131', 'terminal-ansiGreen': '#136c13', 'terminal-ansiYellow': '#949800', 'terminal-ansiBlue': '#0451a5', 'terminal-ansiMagenta': '#bc05bc', 'terminal-ansiCyan': '#0598bc' } },
		// A Gruvbox-like theme that sets no Source Control Graph colours, and has no bright variants of its colours
		'Muted dark': { background: '#202020', foreground: '#ddc7a1', tokens: { ...scmGraphDefaults, 'scmGraph-historyItemRefColor': '#7daea3', 'charts-blue': '#7daea3', 'charts-red': '#ea6962', 'charts-green': '#a9b665', 'charts-yellow': '#d8a657', 'charts-purple': '#d3869b', 'charts-orange': '#e78a4e', 'terminal-ansiRed': '#ea6962', 'terminal-ansiGreen': '#a9b665', 'terminal-ansiYellow': '#d8a657', 'terminal-ansiBlue': '#7daea3', 'terminal-ansiMagenta': '#d3869b', 'terminal-ansiCyan': '#89b482' } }
	};
	const palette = (name: string, limit = 8) => graphThemePalette(graphThemeCandidates((token) => themes[name].tokens[token] ?? ''), themes[name].background, limit);
	// OKLCH chroma, which is how saturated a colour looks
	const chroma = (colour: string) => {
		const [r, g, b] = channels(colour).map((channel) => channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4);
		const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
		return Math.hypot(1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
	};

	it.each(Object.keys(themes))('takes distinct, visible colours from %s', (name) => {
		const colours = palette(name);
		expect(colours.length).toBeGreaterThanOrEqual(GRAPH_THEME_MIN_COLOURS);
		expect(colours.length).toBeLessThanOrEqual(8);
		expect(new Set(colours).size).toBe(colours.length);
		expect(colours[0]).toBe(themes[name].tokens['scmGraph-historyItemRefColor']);
		for (const colour of colours) {
			expect(colour).toMatch(/^#[0-9a-f]{6}$/);
			expect(contrast(colour, themes[name].background)).toBeGreaterThanOrEqual(4.5);
			// A label filled with a lane colour can use the editor background for its text
			expect(graphLabelTextColour(colour, themes[name].background, themes[name].foreground)).toBe(themes[name].background);
		}
	});

	it('uses a theme\'s colours as they are, and adds none, when the theme has enough that are visible', () => {
		expect(palette('Muted dark')).toStrictEqual(['#7daea3', '#d8a657', '#a9b665', '#ea6962', '#d3869b', '#89b482', '#e78a4e']);
		expect(palette('Dark Modern').slice(0, 5)).toStrictEqual(['#59a4f9', '#cca700', '#89d185', '#f14c4c', '#b180d7']);
	});

	it('orders colours by role: the current branch\'s colour, then blue, yellow, green, red, magenta, cyan and orange', () => {
		const tokens: { [token: string]: string } = { ...scmGraphDefaults, 'scmGraph-historyItemRefColor': '#a9b665', 'charts-blue': '#7daea3', 'charts-red': '#ea6962', 'charts-green': '#a9b665', 'charts-yellow': '#d8a657', 'charts-purple': '#d3869b', 'charts-orange': '#e78a4e', 'terminal-ansiCyan': '#89b482' };
		// The current branch is green here, so green leads and is not repeated in its usual place
		expect(graphThemePalette(graphThemeCandidates((token) => tokens[token] ?? ''), '#202020', 8)).toStrictEqual(['#a9b665', '#7daea3', '#d8a657', '#ea6962', '#d3869b', '#89b482', '#e78a4e']);
		// Lane colours that the theme chose for the Source Control Graph have no role, and follow the current branch's colour
		tokens['scmGraph-foreground2'] = '#e78a4e';
		expect(graphThemePalette(graphThemeCandidates((token) => tokens[token] ?? ''), '#202020', 8).slice(0, 3)).toStrictEqual(['#a9b665', '#e78a4e', '#7daea3']);
		// A terminal colour is only used after every role has its chart colour
		expect(palette('Light Modern').indexOf('#0451a5')).toBeGreaterThan(palette('Light Modern').indexOf('#007e9d'));
	});

	it('never returns a colour more saturated than the theme\'s own', () => {
		for (const name of Object.keys(themes)) {
			const most = Math.max(...Object.values(themes[name].tokens).map(chroma));
			for (const colour of palette(name)) expect(chroma(colour)).toBeLessThanOrEqual(most + 0.002);
		}
	});

	it('ignores the default Source Control Graph lane colours, which do not belong to the theme', () => {
		for (const name of Object.keys(themes)) {
			const colours = palette(name);
			for (const colour of Object.values(scmGraphDefaults)) expect(colours).not.toContain(colour.toLowerCase());
		}
		expect(graphThemeCandidates((token) => themes['Dark Modern'].tokens[token])).toHaveLength(GRAPH_THEME_TOKENS.length - 5);
	});

	it('uses Source Control Graph lane colours that a theme has set', () => {
		const tokens: { [token: string]: string } = { ...themes['Dark Modern'].tokens, 'scmGraph-foreground1': '#2dd4bf', 'scmGraph-foreground2': '#ff5fa2' };
		const candidates = graphThemeCandidates((token) => tokens[token]);
		expect(candidates.slice(0, 3)).toStrictEqual(['#59a4f9', '#2dd4bf', '#ff5fa2']);
		expect(graphThemePalette(candidates, '#1f1f1f', 8).slice(0, 3)).toStrictEqual(['#59a4f9', '#2dd4bf', '#ff5fa2']);
	});

	it('merges theme colours that are practically the same', () => {
		// Light Modern's yellow and orange are one ochre once both are dark enough to be seen on white
		expect(palette('Light Modern').filter((colour) => { const [r, g, b] = channels(colour); return r > 130 && g > 80 && g < 130 && b < 40; })).toHaveLength(1);
		expect(graphThemePalette(['#7daea3', '#7daea4', '#ea6962', '#a9b665', '#d8a657'], '#202020', 8)).toStrictEqual(['#7daea3', '#ea6962', '#a9b665', '#d8a657']);
	});

	it('leaves out the colours most like another when a theme has more than can be used', () => {
		// Light Modern has two reds, two greens and two blues; the terminal's magenta and cyan are kept instead of the second of each
		const colours = palette('Light Modern');
		expect(colours).toHaveLength(8);
		expect(colours.slice(0, 5)).toStrictEqual(['#0063d3', '#986d0b', '#31842e', '#e51400', '#652d90']);
		expect(colours).not.toContain('#cd3131');
		expect(colours).not.toContain('#107c10');
		expect(colours).toContain('#bc05bc');
		expect(palette('Muted dark', 3)).toStrictEqual(['#7daea3', '#d8a657', '#ea6962']);
	});

	it('adjusts a colour that is hard to see on the background', () => {
		const dark = graphThemePalette(['#994f00'], '#1f1f1f', 1)[0], light = graphThemePalette(['#ffb000'], '#ffffff', 1)[0];
		expect(contrast('#994f00', '#1f1f1f')).toBeLessThan(3);
		expect(contrast(dark, '#1f1f1f')).toBeGreaterThanOrEqual(4.5);
		expect(luminance(dark)).toBeGreaterThan(luminance('#994f00'));
		expect(contrast(light, '#ffffff')).toBeGreaterThanOrEqual(4.5);
		expect(luminance(light)).toBeLessThan(luminance('#ffb000'));
	});

	it('takes back merged theme colours before inventing any', () => {
		// The second colour is nearly the first and the third cannot be told from it
		expect(graphThemePalette(['#7daea3', '#85b3a0', '#7daea4', '#a9b665'], '#202020', 8).slice(0, 3)).toStrictEqual(['#7daea3', '#a9b665', '#85b3a0']);
	});

	it('invents colours only for a theme with too few, and no more saturated than the theme\'s', () => {
		const colours = graphThemePalette(['#7daea3', '#a9b665'], '#202020', 8);
		expect(colours).toHaveLength(GRAPH_THEME_MIN_COLOURS);
		expect(colours.slice(0, 2)).toStrictEqual(['#7daea3', '#a9b665']);
		for (const colour of colours.slice(2)) {
			expect(chroma(colour)).toBeLessThanOrEqual(chroma('#a9b665') + 0.002);
			expect(contrast(colour, '#202020')).toBeGreaterThanOrEqual(4.5);
		}
	});

	it('still returns a palette when the theme offers no usable colours', () => {
		for (const background of ['#1e1e1e', '#ffffff', '']) {
			const colours = graphThemePalette(['', 'invalid', '#808080', 'rgba(120, 120, 120, 0.5)'], background, 8);
			expect(new Set(colours).size).toBe(GRAPH_THEME_MIN_COLOURS);
			for (const colour of colours) expect(contrast(colour, background || '#000000')).toBeGreaterThanOrEqual(4.5);
		}
		expect(graphThemePalette([], '#1e1e1e', 3)).toHaveLength(3);
	});

	it('reads translucent theme colours as they appear on the background', () => {
		expect(graphThemePalette(['rgba(255, 0, 0, 0.5)'], '#000000', 1)).toStrictEqual(graphThemePalette(['#800000'], '#000000', 1));
		expect(graphThemePalette(['#ff000080'], '#000000', 1)).toStrictEqual(graphThemePalette(['#800000'], '#000000', 1));
	});
});

describe('Graph label text colour', () => {
	it('prefers the editor background, then the editor foreground', () => {
		expect(graphLabelTextColour('#59a4f9', '#1f1f1f', '#cccccc')).toBe('#1f1f1f');
		expect(graphLabelTextColour('#5a2d00', '#1f1f1f', '#cccccc')).toBe('#cccccc');
		expect(graphLabelTextColour('rgb(0, 99, 211)', '#ffffff', '#3b3b3b')).toBe('#ffffff');
	});
	it('falls back to black or white for configured colours that suit neither', () => {
		expect(graphLabelTextColour('#808080', '#777777', '#888888')).toBe('#000000');
		expect(graphLabelTextColour('#555555', '#666666', '#444444')).toBe('#ffffff');
	});
	it('is readable on every colour', () => {
		for (let value = 0; value < 256; value += 5) {
			const colour = '#' + value.toString(16).padStart(2, '0').repeat(3);
			expect(contrast(graphLabelTextColour(colour, '#1f1f1f', '#cccccc'), colour)).toBeGreaterThanOrEqual(4.5);
		}
	});
	it('returns the editor background when the colour is not understood', () => {
		expect(graphLabelTextColour('var(--custom)', '#1f1f1f', '#cccccc')).toBe('#1f1f1f');
	});
});

describe('Lane colour keys', () => {
	const commit = (refs: { heads?: string[]; remotes?: string[] } = {}): GitCommit => ({ hash: '', parents: [], author: '', email: '', date: 0, message: '', heads: refs.heads ?? [], tags: [], remotes: (refs.remotes ?? []).map((name) => ({ name, remote: name.startsWith('local-') ? null : name.split('/')[0] })), stash: null });
	const key = (commits: GitCommit[]) => laneColourKey(commits, commits.map((_, row) => row), 'fallback');

	it('names a lane by the branch nearest its tip', () => {
		expect(key([commit(), commit({ heads: ['zeta', 'alpha'] }), commit({ heads: ['older'] })])).toStrictEqual({ key: 'alpha', trunk: 0, named: true });
	});
	it('gives a branch and its remote-tracking branches the same name', () => {
		expect(key([commit({ remotes: ['origin/feature/login'] })])).toStrictEqual({ key: 'feature/login', trunk: 0, named: true });
		expect(key([commit({ heads: ['local'], remotes: ['origin/another'] })]).key).toBe('local');
		expect(key([commit({ remotes: ['local-ref'] })]).key).toBe('local-ref');
	});
	it('prefers the default branch wherever it is on the lane', () => {
		expect(key([commit({ heads: ['feature'] }), commit(), commit({ heads: ['main'] })])).toStrictEqual({ key: 'main', trunk: 1, named: true });
		expect(key([commit({ heads: ['feature'] }), commit({ remotes: ['origin/master'] })])).toStrictEqual({ key: 'master', trunk: 1, named: true });
	});
	it('prefers the branch at a remote\'s HEAD to a conventional name', () => {
		expect(key([commit({ heads: ['main'] }), commit({ heads: ['next', 'aaa'], remotes: ['origin/next', 'origin/HEAD'] })])).toStrictEqual({ key: 'next', trunk: 2, named: true });
		expect(key([commit({ heads: ['master'] }), commit({ heads: ['aaa', 'develop'], remotes: ['origin/HEAD'] })])).toStrictEqual({ key: 'develop', trunk: 2, named: true });
	});
	it('uses the fallback when no branch points at the lane', () => {
		expect(key([commit(), commit()])).toStrictEqual({ key: 'fallback', trunk: 0, named: false });
		expect(laneColourKey([commit({ heads: ['main'] })], [], 'fallback')).toStrictEqual({ key: 'fallback', trunk: 0, named: false });
	});
});

describe('Lane colour assignment', () => {
	const lane = (key: string, start: number, end: number, extra: Partial<LaneColourRequest> = {}): LaneColourRequest => ({ key, trunk: 0, named: true, start, end, ...extra });
	const unnamed = (column: number, start: number, end: number): LaneColourRequest => ({ key: 'commit ' + column, trunk: 0, named: false, start, end, columns: [column] });
	const names = ['feature/login', 'fix/crash', 'release/2.0', 'docs', 'spike', 'refactor/api', 'hotfix', 'wip'];
	const distinct = ['#59a4f9', '#cca700', '#89d185', '#f14c4c', '#b180d7', '#e5e510', '#0dbc79', '#d053d0']; // No two of these are alike
	// Blue, yellow, green, red, magenta, aqua and orange. Yellow and orange are alike, and so is aqua to both blue and green.
	const muted = ['#7daea3', '#d8a657', '#a9b665', '#ea6962', '#d3869b', '#89b482', '#e78a4e'];
	const named = (colour: number, palette: string[]) => names.concat(Array.from({ length: 40 }, (_, i) => 'branch ' + i)).find((name) => assignLaneColours([lane(name, 0, 1)], palette)[0] === colour)!;

	it('gives a branch one of the three colours after the first, chosen by its name', () => {
		const alone = names.concat(Array.from({ length: 40 }, (_, i) => 'branch ' + i)).map((name) => assignLaneColours([lane(name, 0, 10)], distinct)[0]);
		expect([...new Set(alone)].sort()).toStrictEqual([1, 2, 3]);
		expect(assignLaneColours([lane(names[0], 0, 10)], distinct.slice(0, 2))).toStrictEqual([1]);
	});

	it('keeps a branch\'s colour when rows are added above it or it is drawn alone', () => {
		names.forEach((name) => {
			const alone = assignLaneColours([lane(name, 0, 10)], distinct)[0];
			expect(assignLaneColours([lane(name, 500, 900)], distinct)[0]).toBe(alone);
			expect(assignLaneColours([lane('other', 0, 5), lane(name, 50, 90)], distinct)[1]).toBe(alone);
		});
	});

	it('does not depend on the order in which separate lanes are drawn', () => {
		const first = assignLaneColours([lane('a', 0, 5), lane('b', 10, 15), lane('c', 20, 25)], distinct);
		const second = assignLaneColours([lane('c', 0, 5), lane('a', 10, 15), lane('b', 20, 25)], distinct);
		expect([second[1], second[2], second[0]]).toStrictEqual(first);
	});

	it('gives lanes that no branch points at the first colours that are free, in palette order', () => {
		const lanes = [lane('main', 0, 100, { trunk: 2, columns: [0] }), unnamed(1, 5, 50), unnamed(2, 10, 50), unnamed(3, 15, 50), unnamed(1, 60, 70)];
		expect(assignLaneColours(lanes, muted)).toStrictEqual([0, 1, 2, 3, 1]);
		expect(assignLaneColours([unnamed(0, 0, 5)], muted)).toStrictEqual([1]);
	});

	it('gives lanes that share rows different colours', () => {
		const lanes = Array.from({ length: 8 }, (_, i) => lane('same name', i, 20 + i));
		expect(new Set(assignLaneColours(lanes, distinct)).size).toBe(8);
		// The first lane keeps the colour of its name
		expect(assignLaneColours(lanes, distinct)[0]).toBe(assignLaneColours([lanes[0]], distinct)[0]);
	});

	it('reuses a colour once the lane using it has ended', () => {
		const colours = assignLaneColours([lane('same name', 0, 5), lane('same name', 5, 9), lane('same name', 10, 12)], distinct);
		expect(colours[1]).not.toBe(colours[0]);
		expect(colours[2]).toBe(colours[0]);
	});

	it('keeps a lane off a colour like that of a lane drawn beside it', () => {
		const yellow = named(1, muted);
		for (const request of [lane(yellow, 10, 50, { columns: [2] }), unnamed(2, 10, 50)]) {
			// An orange lane one column away: yellow is too like it, so the next colour is used
			expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6, columns: [1] }), request], muted)).toStrictEqual([6, 2]);
			// Three columns away, or on other rows, the lanes are not neighbours
			expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6, columns: [5] }), request], muted)).toStrictEqual([6, 1]);
			expect(assignLaneColours([lane('pinned', 60, 100, { fixed: 6, columns: [1] }), request], muted)).toStrictEqual([6, 1]);
			// Yellow and green are far enough apart to be neighbours
			expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 2, columns: [1] }), request], muted)).toStrictEqual([2, 1]);
		}
	});

	it('counts lanes exactly two columns apart as neighbours, wherever the columns fall', () => {
		const request = unnamed(2.5, 10, 50);
		expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6, columns: [4.5] }), request], muted)).toStrictEqual([6, 2]);
		expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6, columns: [0.5] }), request], muted)).toStrictEqual([6, 2]);
		expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6, columns: [4.6] }), request], muted)).toStrictEqual([6, 1]);
		expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6, columns: [0.4] }), request], muted)).toStrictEqual([6, 1]);
		// A lane without columns is never beside another
		expect(assignLaneColours([lane('pinned', 0, 100, { fixed: 6 }), request], muted)).toStrictEqual([6, 1]);
	});

	it('follows a lane that changes column', () => {
		// The pinned lane starts five columns away, and moves beside the other lane on its third row
		const pinned = lane('pinned', 0, 100, { fixed: 6, columns: [7, 7, 3] });
		expect(assignLaneColours([pinned, unnamed(2, 0, 1)], muted)).toStrictEqual([6, 1]);
		expect(assignLaneColours([pinned, unnamed(2, 0, 2)], muted)).toStrictEqual([6, 2]);
	});

	it('takes the colour least like its neighbours\' when none is different enough', () => {
		const alike = ['#7daea3', '#89b482', '#a9b665']; // Blue, aqua and green
		const lanes = [lane('main', 0, 100, { trunk: 2, columns: [0] }), unnamed(1, 5, 50), unnamed(2, 10, 50), unnamed(3, 15, 50)];
		// Green, as aqua is too like blue. Then aqua, the only colour left. Then blue, which is at least not the colour of either neighbour.
		expect(assignLaneColours(lanes, alike)).toStrictEqual([0, 2, 1, 0]);
	});

	it('keeps neighbouring lanes apart when there are more lanes than colours', () => {
		const lanes = Array.from({ length: 12 }, (_, i) => lane('branch ' + i, i, 100, { columns: [i] }));
		const colours = assignLaneColours(lanes, distinct.slice(0, 4));
		for (let i = 2; i < colours.length; i++) {
			expect(colours[i]).toBeLessThan(4);
			expect(colours[i]).not.toBe(colours[i - 1]);
			expect(colours[i]).not.toBe(colours[i - 2]);
		}
	});

	it('gives the default branch the first colour, which other lanes only use when nothing else is left', () => {
		for (const trunk of [1, 2] as const) {
			expect(assignLaneColours([lane('develop', 0, 100, { trunk })], distinct)).toStrictEqual([0]);
			const colours = assignLaneColours([lane('main', 10, 100, { trunk }), ...names.map((name, i) => lane(name, i, 50 + i))], distinct);
			expect(colours[0]).toBe(0);
			expect(colours.slice(1, 8)).not.toContain(0);
			expect(new Set(colours.slice(0, 8)).size).toBe(8);
		}
		expect(assignLaneColours([lane('main', 0, 100, { trunk: 2 }), unnamed(1, 5, 10), unnamed(2, 5, 10), unnamed(3, 5, 10)], distinct.slice(0, 3))).toStrictEqual([0, 1, 2, 0]);
	});

	it('prefers the default branch that a remote identifies to one with a conventional name', () => {
		const colours = assignLaneColours([lane('develop', 0, 100, { trunk: 1 }), lane('next', 5, 100, { trunk: 2 }), lane('master', 200, 300, { trunk: 1 })], distinct);
		expect(colours).toStrictEqual([1, 0, 0]);
	});

	it('keeps pinned lanes on their fixed colour', () => {
		const colours = assignLaneColours([lane('main', 0, 100, { fixed: 0, trunk: 2 }), lane('develop', 0, 100, { fixed: 1 }), lane('release', 3, 100, { fixed: 9 }), ...names.map((name, i) => lane(name, i + 1, 50))], distinct);
		expect(colours.slice(0, 3)).toStrictEqual([0, 1, 1]);
		for (const colour of colours.slice(3)) expect([0, 1]).not.toContain(colour);
	});

	it('treats colours it does not understand as different from every other', () => {
		expect(assignLaneColours([lane('main', 0, 100, { trunk: 2, columns: [0] }), unnamed(1, 5, 10), unnamed(2, 5, 10)], ['a', 'b', 'c'])).toStrictEqual([0, 1, 2]);
	});

	it('handles a single colour and no lanes', () => {
		expect(assignLaneColours([lane('a', 0, 5), lane('b', 0, 5)], ['#59a4f9'])).toStrictEqual([0, 0]);
		expect(assignLaneColours([], distinct)).toStrictEqual([]);
	});
});
