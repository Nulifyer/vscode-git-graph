import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SyntaxEnvironment, SyntaxHighlighter, SyntaxSettings, detectLanguage, findTheme, globMatches, parseJsonc, readCatalogue } from '../src/syntaxHighlighter';
import { SYNTAX_ITALIC, SYNTAX_UNEXPECTED_BRACKET, unpackSyntaxStyle } from '../src/utils/compareModel';

let directory: string;

const manifest = {
	contributes: {
		languages: [{ id: 'fake', extensions: ['.fk'], configuration: './language.json' }, { id: 'shell', filenames: ['Buildfile'], firstLine: '^#!.*\\bsh\\b' }],
		grammars: [{ language: 'fake', scopeName: 'source.fake', path: './fake.json' }],
		themes: [{ id: 'Fixture Dark', label: 'Fixture Dark', uiTheme: 'vs-dark', path: './theme.json' }]
	}
};
const grammar = {
	scopeName: 'source.fake',
	patterns: [
		{ match: '\\b(let)\\b', name: 'keyword.control.fake' },
		{ begin: '"', end: '"', name: 'string.quoted.double.fake' },
		{ match: '//.*$', name: 'comment.line.fake' },
		{ begin: '/\\*', end: '\\*/', name: 'comment.block.fake' }
	]
};

beforeEach(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'git-graphity-syntax-'));
	await mkdir(path.join(directory, 'themes'));
	await writeFile(path.join(directory, 'package.json'), JSON.stringify(manifest));
	await writeFile(path.join(directory, 'fake.json'), JSON.stringify(grammar));
	await writeFile(path.join(directory, 'language.json'), '{\n\t// Comments and trailing commas, as in VS Code\'s own files\n\t"brackets": [["{", "}"], ["(", ")"],],\n}');
	await writeFile(path.join(directory, 'base.json'), JSON.stringify({ colors: { 'editor.foreground': '#cccccc' }, tokenColors: [{ scope: 'keyword', settings: { foreground: '#aa0000' } }] }));
	await writeFile(path.join(directory, 'theme.json'), JSON.stringify({ include: './base.json', tokenColors: [{ scope: 'string', settings: { foreground: '#00aa00', fontStyle: 'italic' } }, { settings: { foreground: '#ffffff' } }] }));
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

/** What the highlighter logged, as [error, message] pairs. */
let logged: [boolean, string][];

function environment(settings: Partial<SyntaxSettings> = {}, brackets = true): SyntaxEnvironment {
	logged = [];
	return {
		extensions: () => [{ path: directory, manifest }],
		settings: () => ({ themeKind: 'dark', themeNames: ['Fixture Dark'], tokenColorCustomizations: undefined, semanticTokenColorCustomizations: undefined, fileAssociations: {}, maxLineLength: 20000, ...settings }),
		brackets: () => ({ enabled: brackets, independent: false }),
		logger: { log: (message) => logged.push([false, message]), logError: (message) => logged.push([true, message]) }
	};
}

/** One line as [text, colour, font style, bracket] runs, for readable expectations. */
function runs(text: string, tokens: ReadonlyArray<number>, colours: ReadonlyArray<string | null>) {
	const out: [string, string | null, number, number][] = [];
	for (let i = 0; i < tokens.length; i += 2) {
		const style = unpackSyntaxStyle(tokens[i + 1]);
		out.push([text.substring(tokens[i], i + 2 < tokens.length ? tokens[i + 2] : text.length), style.colour > 1 ? colours[style.colour]!.toLowerCase() : null, style.fontStyle, style.bracket]);
	}
	return out;
}

describe('SyntaxHighlighter', () => {
	const lines = ['let a = "(" // )', 'f(g(1))', ')'];

	it('colours tokens from the theme it includes and its own rules, and brackets by nesting level outside strings and comments', async () => {
		const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'src/a.fk', lines }]))!;
		const [first, second, third] = result.files[0]!;
		expect(runs(lines[0], first, result.colours)).toEqual([
			['let', '#aa0000', 0, 0],
			[' a = ', null, 0, 0],
			['"("', '#00aa00', SYNTAX_ITALIC, 0],
			// Runs in the same style merge; the comment has no colour of its own here
			[' // )', null, 0, 0]
		]);
		expect(runs(lines[1], second, result.colours).filter((run) => run[3] !== 0).map((run) => [run[0], run[3]])).toEqual([['(', 1], ['(', 2], [')', 2], [')', 1]]);
		expect(runs(lines[2], third, result.colours)).toEqual([[')', null, 0, SYNTAX_UNEXPECTED_BRACKET]]);
	});

	it('applies the person\'s token colour customisations, general and for this theme', async () => {
		const customisations = { comments: '#123456', '[Fixture Dark]': { textMateRules: [{ scope: 'keyword', settings: { foreground: '#654321' } }] }, '[Other]': { keywords: '#000000' } };
		const result = (await new SyntaxHighlighter(environment({ tokenColorCustomizations: customisations })).highlight([{ path: 'a.fk', lines }]))!;
		const first = runs(lines[0], result.files[0]![0], result.colours);
		expect(first[0]).toEqual(['let', '#654321', 0, 0]);
		expect(first[first.length - 1]).toEqual(['// )', '#123456', 0, 0]);
		expect(first[first.length - 2]).toEqual([' ', null, 0, 0]);
	});

	it('pairs brackets the editor doesn\'t colour without counting them, and leaves < > uncoloured unless asked', async () => {
		const text = ['{a${f(1)}<b>}'];
		const levels = async (configuration: object) => {
			await writeFile(path.join(directory, 'language.json'), JSON.stringify(configuration));
			const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: text }]))!;
			return runs(text[0], result.files[0]![0], result.colours).map((run) => [run[0], run[3]]);
		};
		const brackets = [['${', '}'], ['{', '}'], ['(', ')'], ['<', '>']];
		// As TypeScript's configuration has it: `${` pairs with `}` but isn't coloured, so `(` inside is one level in
		expect(await levels({ brackets, colorizedBracketPairs: [['{', '}'], ['(', ')']] })).toEqual([
			['{', 1], ['a${f', 0], ['(', 2], ['1', 0], [')', 2], ['}<b>', 0], ['}', 1]
		]);
		// Without colorizedBracketPairs, every pair but < > is coloured
		expect(await levels({ brackets })).toEqual([
			['{', 1], ['a', 0], ['${', 2], ['f', 0], ['(', 3], ['1', 0], [')', 3], ['}', 2], ['<b>', 0], ['}', 1]
		]);
	});

	it('marks an opening bracket that nothing closes as unexpected, as the editor does', async () => {
		const text = ['f(a[1)', '{ (', '}', '('];
		const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: text }]))!;
		await writeFile(path.join(directory, 'language.json'), JSON.stringify({ brackets: [['{', '}'], ['(', ')'], ['[', ']']] }));
		const withSquare = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: text }]))!;
		const levels = (file: ReadonlyArray<ReadonlyArray<number>>) => text.map((line, index) => runs(line, file[index], result.colours).filter((run) => run[3] !== 0).map((run) => [run[0], run[3]]));
		// `[` isn't a bracket of the first configuration
		expect(levels(result.files[0]!)).toEqual([[['(', 1], [')', 1]], [['{', 1], ['(', SYNTAX_UNEXPECTED_BRACKET]], [['}', 1]], [['(', SYNTAX_UNEXPECTED_BRACKET]]]);
		// `)` closes `(` past the `[` still open, which stays without a partner
		expect(levels(withSquare.files[0]!)[0]).toEqual([['(', 1], ['[', SYNTAX_UNEXPECTED_BRACKET], [')', 1]]);
	});

	it('pairs word brackets whatever their case, where they stand as whole words', async () => {
		await writeFile(path.join(directory, 'language.json'), JSON.stringify({ brackets: [['begin', 'end'], ['(', ')']] }));
		const text = ['BEGIN beginning (x) End', 'send'];
		const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: text }]))!;
		expect(runs(text[0], result.files[0]![0], result.colours).filter((run) => run[3] !== 0).map((run) => [run[0], run[3]])).toEqual([['BEGIN', 1], ['(', 2], [')', 2], ['End', 1]]);
		expect(runs(text[1], result.files[0]![1], result.colours).every((run) => run[3] === 0)).toBe(true);
	});

	it('takes the editor\'s text colour from a TextMate theme\'s rule without a scope', async () => {
		await writeFile(path.join(directory, 'theme.json'), JSON.stringify({ settings: [{ settings: { foreground: '#abcdef' } }, { scope: 'keyword', settings: { foreground: '#aa0000' } }] }));
		const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines }]))!;
		expect(result.colours[1]!.toLowerCase()).toBe('#abcdef');
		expect(runs(lines[0], result.files[0]![0], result.colours)[0]).toEqual(['let', '#aa0000', 0, 0]);
	});

	it('leaves brackets alone when bracket pair colouring is off', async () => {
		const result = (await new SyntaxHighlighter(environment({}, false)).highlight([{ path: 'a.fk', lines }]))!;
		expect(result.files[0]!.flatMap((tokens) => runs('', tokens, result.colours)).every((run) => run[3] === 0)).toBe(true);
	});

	it('uses file associations, skips unknown files and over-long lines, and needs a theme', async () => {
		const highlighter = new SyntaxHighlighter(environment({ fileAssociations: { '*.txt': 'fake' }, maxLineLength: 10 }));
		const result = (await highlighter.highlight([{ path: 'notes.txt', lines: ['let x', 'let a very long line'] }, { path: 'image.zz', lines: ['let'] }]))!;
		expect(result.files[0]![0].length).toBeGreaterThan(0);
		expect(result.files[0]![1]).toEqual([]);
		expect(result.files[1]).toBeNull();
		expect(await new SyntaxHighlighter(environment({ themeNames: ['Missing'] })).highlight([{ path: 'a.fk', lines }])).toBeNull();
	});

	it('finds a theme of VS Code\'s own by the name it had before VS Code renamed it', () => {
		const theme = (id: string, uiTheme: string) => ({ id, label: id, uiTheme, path: './theme.json' });
		const catalogue = readCatalogue([{ path: directory, manifest: { contributes: { themes: [theme('Dark Modern', 'vs-dark'), theme('Default Light+', 'vs'), theme('Light+', 'vs')] } } }], {});
		const find = (...themeNames: string[]) => findTheme(catalogue, { themeKind: 'dark', themeNames, tokenColorCustomizations: undefined, semanticTokenColorCustomizations: undefined, fileAssociations: {}, maxLineLength: 20000 })?.id;
		expect(find('Default Dark Modern')).toBe('Dark Modern');
		// A theme that still has the old name keeps it
		expect(find('Default Light+')).toBe('Default Light+');
		expect(find('Experimental Dark')).toBeUndefined();
	});

	it('logs why code is plain, once until it reloads', async () => {
		const missing = new SyntaxHighlighter(environment({ themeNames: ['Missing', 'Also Missing'] }));
		await missing.highlight([{ path: 'a.fk', lines }]);
		await missing.highlight([{ path: 'b.fk', lines }]);
		expect(logged).toEqual([[false, 'No installed extension contributes the colour theme "Missing" or "Also Missing", so the Compare view shows code without syntax colours. In a remote window, a theme installed only on the local machine can\'t be read.']]);
		missing.reset();
		await missing.highlight([{ path: 'a.fk', lines }]);
		expect(logged.length).toBe(2);

		await writeFile(path.join(directory, 'theme.json'), '{ not json');
		await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines }]);
		expect(logged).toEqual([[true, expect.stringMatching(/^Unable to read the colour theme "Fixture Dark" from .*theme\.json, so the Compare view shows code without syntax colours: /)]]);
	});

	it('logs a grammar it can\'t read once, and shows the code plain', async () => {
		await writeFile(path.join(directory, 'fake.json'), '{ not json');
		const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines }]))!;
		expect(result.files[0]).toBeNull();
		expect(logged).toEqual([[true, expect.stringMatching(/^Unable to read the grammar source\.fake from .*fake\.json, so the Compare view shows code that uses it without syntax colours: /)]]);
	});

	it('logs a language configuration it can\'t read, and colours the code without bracket pairs', async () => {
		await writeFile(path.join(directory, 'language.json'), '{ not json');
		const result = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines }]))!;
		expect(runs(lines[1], result.files[0]![1], result.colours).every((run) => run[3] === 0)).toBe(true);
		expect(logged).toEqual([[true, expect.stringMatching(/^Unable to read the language configuration for fake from .*language\.json, so the Compare view doesn't colour its bracket pairs: /)]]);
	});

	it('tells the language VS Code would give a file', () => {
		const highlighter = new SyntaxHighlighter(environment({ fileAssociations: { '*.txt': 'fake' } }));
		expect(highlighter.languageOf('src/a.fk', '')).toBe('fake');
		expect(highlighter.languageOf('notes.txt', '')).toBe('fake');
		expect(highlighter.languageOf('run', '#!/bin/sh')).toBe('shell');
		expect(highlighter.languageOf('image.zz', '')).toBeNull();
	});

	it('stops when the signal aborts', async () => {
		const abort = new AbortController();
		abort.abort();
		expect(await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines }], abort.signal)).toBeNull();
	});

	describe('semantic tokens', () => {
		beforeEach(async () => {
			await writeFile(path.join(directory, 'theme.json'), JSON.stringify({ include: './base.json', semanticHighlighting: true, semanticTokenColors: { variable: '#0000aa', 'variable.readonly': { foreground: '#aa00aa', bold: true } } }));
		});

		it('follow the theme and the person\'s settings for turning semantic highlighting on', async () => {
			const enabled = (settings: Partial<SyntaxSettings>) => new SyntaxHighlighter(environment(settings)).themeUsesSemanticTokens();
			expect(await enabled({})).toBe(true);
			expect(await enabled({ semanticTokenColorCustomizations: { enabled: false } })).toBe(false);
			expect(await enabled({ tokenColorCustomizations: { semanticHighlighting: false } })).toBe(false);
			// The newer setting decides before the older one
			expect(await enabled({ semanticTokenColorCustomizations: { enabled: true }, tokenColorCustomizations: { semanticHighlighting: false } })).toBe(true);
			// VS Code skips a false value under a theme's name
			expect(await enabled({ semanticTokenColorCustomizations: { '[Fixture Dark]': { enabled: false } } })).toBe(true);
			expect(await enabled({ themeNames: ['Missing'] })).toBe(false);
		});

		it('colour over the TextMate styles with the theme\'s rules and the person\'s rules for this theme', async () => {
			const highlighter = new SyntaxHighlighter(environment({ semanticTokenColorCustomizations: { '[Fixture Dark]': { rules: { 'variable.readonly': '#00aaaa' } } } }));
			const text = ['let a = b'];
			const result = (await highlighter.highlight([{ path: 'a.fk', lines: text }]))!;
			const tokens = { types: ['variable'], modifiers: ['readonly'], data: [0, 4, 1, 0, 1, 0, 4, 1, 0, 0], language: 'fake', lines: text };
			const added = (await highlighter.addSemanticTokens(result.colours, result.files[0]!, text, tokens))!;
			expect(runs(text[0], added.file[0], added.colours)).toEqual([['let', '#aa0000', 0, 0], [' ', null, 0, 0], ['a', '#00aaaa', 2, 0], [' = ', null, 0, 0], ['b', '#0000aa', 0, 0]]);
			// The TextMate colours stay as they were
			expect(added.colours.slice(0, result.colours.length)).toEqual(result.colours);
			expect(runs(text[0], result.files[0]![0], result.colours)).toEqual([['let', '#aa0000', 0, 0], [' a = b', null, 0, 0]]);
		});
	});
});

describe('detectLanguage and globMatches', () => {
	const catalogue = readCatalogue([{ path: '/ext', manifest }], { 'docs/**/*.md': 'fake' });

	it('prefers associations, then file names, then extensions, then first lines', () => {
		expect(detectLanguage(catalogue, 'docs/guide/intro.md', '')).toBe('fake');
		expect(detectLanguage(catalogue, 'tools/buildfile', '')).toBe('shell');
		expect(detectLanguage(catalogue, 'src/A.FK', '')).toBe('fake');
		expect(detectLanguage(catalogue, 'scripts/run', '#!/bin/sh')).toBe('shell');
		expect(detectLanguage(catalogue, 'README', 'hello')).toBeNull();
	});

	it('gives a tie to the language contributed last, and otherwise to the longest match', () => {
		const extension = (...languages: object[]) => ({ path: '/ext', manifest: { contributes: { languages } } });
		const later = readCatalogue([
			extension({ id: 'c', extensions: ['.h'], filenamePatterns: ['*.gen.*'] }),
			extension({ id: 'cpp', extensions: ['.h'] }, { id: 'template', extensions: ['.tpl.h'], filenamePatterns: ['*.gen.h'] })
		], { '*.h': 'c', 'vendor/*.h': 'objc' });
		expect(detectLanguage(readCatalogue([extension({ id: 'c', extensions: ['.h'] }), extension({ id: 'cpp', extensions: ['.h'] })], {}), 'a.h', '')).toBe('cpp');
		const unassociated = readCatalogue([extension({ id: 'c', extensions: ['.h'], filenamePatterns: ['*.gen.*'] }), extension({ id: 'template', extensions: ['.tpl.h'], filenamePatterns: ['*.gen.h'] })], {});
		expect(detectLanguage(unassociated, 'a.tpl.h', '')).toBe('template');
		expect(detectLanguage(unassociated, 'a.gen.h', '')).toBe('template');
		expect(detectLanguage(unassociated, 'a.gen.c', '')).toBe('c');
		expect(detectLanguage(later, 'vendor/a.h', '')).toBe('objc');
		expect(detectLanguage(later, 'src/a.h', '')).toBe('c');
	});

	it('matches VS Code globs', () => {
		expect(globMatches('*.{ts,tsx}', 'a.tsx')).toBe(true);
		expect(globMatches('*.ts', 'dir/a.ts')).toBe(false);
		expect(globMatches('**/test/*.js', 'src/test/a.js')).toBe(true);
		expect(globMatches('src/*.js', 'pkg/src/a.js')).toBe(true);
	});

	it('reads JSON with comments and trailing commas, leaving strings alone', () => {
		expect(parseJsonc('{ "a": "// not a comment", /* note */ "b": [1, 2,], }')).toEqual({ a: '// not a comment', b: [1, 2] });
		expect(parseJsonc('{ "scope": "a, }", "list": ["x,]", /* gone */ ], // end\n}')).toEqual({ scope: 'a, }', list: ['x,]'] });
	});
});

describe('SyntaxHighlighter sharing work', () => {
	it('colours files that share lines exactly as it colours each alone, bracket levels included', async () => {
		// The right side opens a comment and a bracket that the left doesn't, so lines both have start in other states
		const left = ['let a = 1', 'f(x)', 'let s = "t"', '}', 'g((y))', 'let b = 2'];
		const right = ['let a = 1', '{ /*', 'f(x)', '*/', 'let s = "t"', '}', 'g((y))', 'let b = 2', 'let s = "t"'];
		const both = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: left }, { path: 'a.fk', lines: right }]))!;
		const leftAlone = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: left }]))!;
		const rightAlone = (await new SyntaxHighlighter(environment()).highlight([{ path: 'a.fk', lines: right }]))!;
		expect(both.files[0]).toEqual(leftAlone.files[0]);
		expect(both.files[1]).toEqual(rightAlone.files[0]);
		expect(both.colours).toEqual(rightAlone.colours);
	});

	it('keeps the colours of a file it coloured before, until it is reset', async () => {
		const lines = ['let a = "b"', 'f(1)'];
		const highlighter = new SyntaxHighlighter(environment());
		const first = (await highlighter.highlight([{ path: 'a.fk', lines }]))!;
		expect((await highlighter.highlight([{ path: 'b.fk', lines }]))!.files[0]).toBe(first.files[0]);
		highlighter.reset();
		const fresh = (await highlighter.highlight([{ path: 'a.fk', lines }]))!;
		expect(fresh.files[0]).not.toBe(first.files[0]);
		expect(fresh.files[0]).toEqual(first.files[0]);
	});

	it('lets the extension host do other work while it colours long lines', async () => {
		const highlighter = new SyntaxHighlighter(environment());
		await highlighter.highlight([{ path: 'a.fk', lines: ['let a'] }]);
		const text = Array.from({ length: 150 }, (_, line) => 'let x' + line + ' = f(a) "b" '.repeat(1500));
		let last = Date.now(), longest = 0, done = false;
		const turn = () => {
			if (done) return;
			const now = Date.now();
			longest = Math.max(longest, now - last);
			last = now;
			setImmediate(turn);
		};
		setImmediate(turn);
		const started = Date.now();
		await highlighter.highlight([{ path: 'b.fk', lines: text }]);
		const took = Date.now() - started;
		done = true;
		// The stretch still open when colouring ends counts too
		longest = Math.max(longest, Date.now() - last);
		// Colouring takes far longer than any stretch without a break
		expect(took).toBeGreaterThan(200);
		expect(longest).toBeLessThan(60);
	});
});
