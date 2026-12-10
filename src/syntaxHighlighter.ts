import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import * as path from 'path';
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma';
import { IGrammar, INITIAL, IOnigLib, IRawGrammar, IRawTheme, Registry, StateStack, parseRawGrammar } from 'vscode-textmate';
import { SemanticScopeContribution, SemanticTokenStyles, SemanticTokens, applySemanticTokens } from './semanticTokenStyles';
import { SYNTAX_BRACKET_LEVELS, SYNTAX_UNEXPECTED_BRACKET, packSyntaxStyle, unpackSyntaxStyle } from './utils/compareModel';

/** An installed extension, as far as syntax colouring needs one. */
export interface SyntaxExtension {
	readonly path: string;
	readonly manifest: unknown;
}

export type SyntaxThemeKind = 'light' | 'dark' | 'highContrast' | 'highContrastLight';

export interface SyntaxSettings {
	/** The kind of the colour theme in use. */
	readonly themeKind: SyntaxThemeKind;
	/** Colour theme setting values that may name the theme in use, most likely first. */
	readonly themeNames: ReadonlyArray<string>;
	/** The `editor.tokenColorCustomizations` setting. */
	readonly tokenColorCustomizations: unknown;
	/** The `editor.semanticTokenColorCustomizations` setting. */
	readonly semanticTokenColorCustomizations: unknown;
	/** The `files.associations` setting. */
	readonly fileAssociations: Readonly<Record<string, string>>;
	/** The `editor.maxTokenizationLineLength` setting: longer lines are shown without colours. */
	readonly maxLineLength: number;
}

export interface SyntaxBracketSettings {
	/** `editor.bracketPairColorization.enabled` for the language. */
	readonly enabled: boolean;
	/** `editor.bracketPairColorization.independentColorPoolPerBracketType` for the language. */
	readonly independent: boolean;
}

/** Where the highlighter reports problems, such as a theme it can't find, so people can see why code is plain. */
export interface SyntaxLogger {
	log: (message: string) => void;
	logError: (message: string) => void;
}

/** What the highlighter reads from VS Code. Tests give it fixture extensions and settings instead. */
export interface SyntaxEnvironment {
	extensions: () => ReadonlyArray<SyntaxExtension>;
	settings: () => SyntaxSettings;
	brackets: (languageId: string) => SyntaxBracketSettings;
	logger: SyntaxLogger;
}

/** Report a problem once until the highlighter reloads. The key tells problems apart. */
type Report = (key: string, message: string, error?: boolean) => void;

/** One file's lines in order, with the path that decides its language. */
export interface SyntaxFile {
	readonly path: string;
	readonly lines: ReadonlyArray<string>;
}

export interface SyntaxResult {
	readonly colours: ReadonlyArray<string | null>;
	/** Per file: per line, [start column, style] pairs. Null when no grammar applies to the file. */
	readonly files: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>> | null>;
}

/** Stop colouring a file after this long; its remaining lines are shown plain. */
const TIME_BUDGET_MS = 3000;
/** Let the extension host handle other work after colouring for this long, as it is shared with every extension. */
const SLICE_MS = 10;
/** Stop tokenizing a line after this long, as the editor does. The rest of the line keeps the colour it had reached. */
const LINE_TIME_LIMIT_MS = 500;
/** How many lines of coloured files to keep, so a side that didn't change, or a file shown again, isn't coloured again. */
const CACHE_LINES = 100000;

interface TokenizedFile {
	readonly lines: ReadonlyArray<ReadonlyArray<number>>;
	readonly memo: LineMemo;
}

/**
 * Colours code the way VS Code's editor does: the TextMate grammars that installed extensions contribute, the
 * colour theme in use with the person's token colour customisations, and bracket pair levels.
 */
export class SyntaxHighlighter {
	private state: Promise<HighlightState | null> | null = null;
	private catalogue: SyntaxCatalogue | null = null;
	/** Coloured files by their language and text, least recently used first. */
	private readonly cache = new Map<string, TokenizedFile>();
	/** Problems already reported since the highlighter last loaded. */
	private readonly reported = new Set<string>();
	private readonly report: Report = (key, message, error = false) => {
		if (this.reported.has(key)) return;
		this.reported.add(key);
		if (error) this.environment.logger.logError(message);
		else this.environment.logger.log(message);
	};

	constructor(private readonly environment: SyntaxEnvironment) { }

	/** Forget the loaded theme, grammars and settings, after any of them changed. */
	public reset() {
		this.state = null;
		this.catalogue = null;
		this.cache.clear();
		this.reported.clear();
	}

	/** The language VS Code would give a file, or null when no installed extension knows it. */
	public languageOf(filePath: string, firstLine: string) {
		return detectLanguage(this.readCatalogue(), filePath, firstLine);
	}

	private readCatalogue() {
		if (this.catalogue === null) this.catalogue = readCatalogue(this.environment.extensions(), this.environment.settings().fileAssociations);
		return this.catalogue;
	}

	private loadState() {
		if (this.state === null) this.state = loadState(this.environment, this.readCatalogue(), this.report);
		return this.state;
	}

	/**
	 * Colour some files. Returns null when there's no colour theme to colour with, or when the signal aborts.
	 * Each file is tokenized from its first line, so a file must be given whole. A line the file before it also has,
	 * starting in the same grammar state, takes that line's tokens, so the two sides of a diff share their work.
	 */
	public async highlight(files: ReadonlyArray<SyntaxFile>, signal?: AbortSignal): Promise<SyntaxResult | null> {
		const state = await this.loadState();
		if (state === null) return null;
		const out: (ReadonlyArray<ReadonlyArray<number>> | null)[] = [];
		let previous: LineMemo | null = null;
		for (const file of files) {
			const result = await this.tokenize(state, file, previous, signal);
			if (signal?.aborted) return null;
			out.push(result?.lines ?? null);
			if (result !== null) previous = result.memo;
		}
		return { colours: state.registry.getColorMap(), files: out };
	}

	/**
	 * Whether the theme in use, with the person's customisations, turns semantic highlighting on. That decides it
	 * when `editor.semanticHighlighting.enabled` is left to the theme.
	 */
	public async themeUsesSemanticTokens() {
		return (await this.loadState())?.semantic.enabled ?? false;
	}

	/**
	 * Lay a file's semantic tokens over the colours `highlight` gave it, as the editor does with semantic highlighting
	 * on. Returns the colour map and the file's new styles, or null when there's no colour theme.
	 * @param colours The colour map `highlight` returned.
	 * @param file The file's styles that `highlight` returned.
	 * @param lines The file's lines, as given to `highlight`.
	 */
	public async addSemanticTokens(colours: ReadonlyArray<string | null>, file: ReadonlyArray<ReadonlyArray<number>>, lines: ReadonlyArray<string>, tokens: SemanticTokens) {
		const state = await this.loadState();
		if (state === null) return null;
		const outColours = [...colours], outFile = file.map((line) => [...line]);
		applySemanticTokens(outFile, lines, tokens, state.semantic.styles, outColours);
		return { colours: outColours, file: outFile };
	}

	private async tokenize(state: HighlightState, file: SyntaxFile, previous: LineMemo | null, signal?: AbortSignal): Promise<TokenizedFile | null> {
		const language = detectLanguage(state.catalogue, file.path, file.lines.length > 0 ? file.lines[0] : '');
		if (language === null) return null;
		const grammar = await state.grammarFor(language);
		if (grammar === null) return null;
		const key = language + '\u0000' + textDigest(file.lines), cached = this.cache.get(key);
		if (cached !== undefined) {
			this.cache.delete(key);
			this.cache.set(key, cached);
			return cached;
		}
		const report = (problem: string, message: string) => this.report(problem + '\u0000' + file.path, message);

		const brackets = new BracketTracker(await this.bracketPairs(state, language), this.environment.brackets(language).independent);
		const lines: number[][] = [], memo = new LineMemo(grammar), shared = previous !== null && previous.grammar === grammar ? previous : null;
		const reader = { next: 0 }, started = Date.now();
		let stack: StateStack = INITIAL, whole = true, slice = started;
		for (let i = 0; i < file.lines.length; i++) {
			if (Date.now() - slice >= SLICE_MS) {
				await new Promise((resolve) => setImmediate(resolve));
				if (signal?.aborted) return null;
				slice = Date.now();
				if (slice - started > TIME_BUDGET_MS) {
					report('time', 'Stopped colouring ' + file.path + ' in the Compare view after ' + TIME_BUDGET_MS / 1000 + ' seconds, at line ' + (i + 1) + ' of ' + file.lines.length + '. The rest of the file is shown without syntax colours.');
					whole = false;
					break;
				}
			}
			const text = file.lines[i];
			if (text.length > state.settings.maxLineLength) {
				lines.push([]);
				continue;
			}
			const same = shared === null ? -1 : shared.find(reader, text, stack);
			let tokens: Uint32Array, end: StateStack;
			if (same >= 0) {
				tokens = shared!.tokens[same];
				end = shared!.ends[same];
			} else {
				let result;
				try {
					result = grammar.tokenizeLine2(text, stack, LINE_TIME_LIMIT_MS);
				} catch (error) {
					// A grammar can fail on a line, such as one whose rules include each other in a cycle
					report('line', 'The ' + language + ' grammar failed on line ' + (i + 1) + ' of ' + file.path + ', so the Compare view shows that line without syntax colours: ' + errorText(error));
					lines.push([]);
					continue;
				}
				if (result.stoppedEarly) {
					// As in the editor, the line keeps the tokens it reached, and the next line starts as this one did
					report('slow', 'Colouring line ' + (i + 1) + ' of ' + file.path + ' in the Compare view took longer than ' + LINE_TIME_LIMIT_MS + ' ms, so part of that line is shown without syntax colours.');
					whole = false;
					lines.push(brackets.encode(i, text, result.tokens));
					continue;
				}
				tokens = result.tokens;
				end = result.ruleStack;
			}
			memo.add(text, stack, tokens, end);
			stack = end;
			lines.push(brackets.encode(i, text, tokens));
		}
		brackets.markUnclosed(lines, file.lines, whole);
		while (lines.length < file.lines.length) lines.push([]);
		const tokenized = { lines, memo };
		// Kept even when time ran out, so a large file isn't coloured again, for as long, each time it is shown
		this.remember(key, tokenized, file.lines.length);
		return tokenized;
	}

	private remember(key: string, file: TokenizedFile, size: number) {
		if (size > CACHE_LINES) return;
		this.cache.set(key, file);
		let total = 0;
		for (const entry of this.cache.values()) total += entry.lines.length;
		for (const [oldest, entry] of this.cache) {
			if (total <= CACHE_LINES) break;
			this.cache.delete(oldest);
			total -= entry.lines.length;
		}
	}

	/**
	 * The bracket pairs of a file's language and of the languages its grammar embeds, by the language number tokens
	 * carry. Empty when bracket pair colouring is off for the file's language: as in the editor, the document's
	 * language decides that, and each part of it pairs the brackets of its own language.
	 */
	private async bracketPairs(state: HighlightState, language: string) {
		const pairsByLanguage = new Map<number, ReadonlyArray<BracketPair>>();
		if (!this.environment.brackets(language).enabled) return pairsByLanguage;
		const grammar = state.catalogue.grammarByLanguage.get(language);
		const embedded = grammar === undefined ? [] : Object.values(embeddedLanguages(state.catalogue, grammar));
		for (const id of new Set([language, ...embedded])) {
			const pairs = await state.bracketPairs(id);
			if (pairs.length > 0) pairsByLanguage.set(state.languageNumber(id), pairs);
		}
		return pairsByLanguage;
	}
}


/**
 * A file's lines with the grammar state each started in, and the tokens and state it ended with. Tokens depend only
 * on a line's text and its starting state, so a line of another file with the same text and state takes the same.
 */
class LineMemo {
	public readonly texts: string[] = [];
	public readonly starts: StateStack[] = [];
	public readonly tokens: Uint32Array[] = [];
	public readonly ends: StateStack[] = [];
	private readonly byText = new Map<string, number[]>();

	constructor(public readonly grammar: IGrammar) { }

	public add(text: string, start: StateStack, tokens: Uint32Array, end: StateStack) {
		const index = this.texts.length;
		this.texts.push(text);
		this.starts.push(start);
		this.tokens.push(tokens);
		this.ends.push(end);
		const same = this.byText.get(text);
		if (same === undefined) this.byText.set(text, [index]); else same.push(index);
	}

	/**
	 * The line with this text and starting state, or -1. Lines are matched in order, as a diff pairs them: the line
	 * after the last one matched first, then the next later line with the same text.
	 */
	public find(reader: { next: number }, text: string, start: StateStack) {
		let index = reader.next;
		if (index >= this.texts.length || this.texts[index] !== text) {
			const same = this.byText.get(text);
			if (same === undefined) return -1;
			let low = 0, high = same.length;
			while (low < high) {
				const middle = (low + high) >> 1;
				if (same[middle] < reader.next) low = middle + 1; else high = middle;
			}
			if (low === same.length) return -1;
			index = same[low];
		}
		const from = this.starts[index];
		if (from !== start && !from.equals(start)) return -1;
		reader.next = index + 1;
		return index;
	}
}

/** A digest of a file's text, to know a file coloured before. */
function textDigest(lines: ReadonlyArray<string>) {
	const hash = createHash('sha1');
	for (const line of lines) hash.update(line).update('\n');
	return hash.digest('base64') + lines.length;
}

/* Grammars and languages */

interface LanguageContribution {
	readonly extensions: string[];
	readonly filenames: string[];
	readonly filenamePatterns: string[];
	readonly firstLines: RegExp[];
	configuration: string | null;
}

interface GrammarContribution {
	readonly scopeName: string;
	readonly path: string;
	readonly language: string | null;
	readonly embeddedLanguages: Readonly<Record<string, string>>;
	readonly tokenTypes: Readonly<Record<string, string>>;
	readonly injectTo: ReadonlyArray<string>;
	readonly balancedBracketScopes: ReadonlyArray<string>;
	readonly unbalancedBracketScopes: ReadonlyArray<string>;
}

interface ThemeContribution {
	readonly id: string;
	readonly label: string;
	readonly uiTheme: string;
	readonly path: string;
}

export interface SyntaxCatalogue {
	readonly languages: Map<string, LanguageContribution>;
	readonly grammars: Map<string, GrammarContribution>;
	readonly grammarByLanguage: Map<string, GrammarContribution>;
	readonly injections: Map<string, string[]>;
	readonly themes: ThemeContribution[];
	readonly associations: Readonly<Record<string, string>>;
	/** The super types of semantic token types extensions add. */
	readonly semanticSuperTypes: Map<string, string>;
	/** The TextMate scopes extensions give semantic token selectors. */
	readonly semanticScopes: SemanticScopeContribution[];
}

/** Gather the languages, grammars and themes that extensions contribute. Later contributions win, as in VS Code. */
export function readCatalogue(extensions: ReadonlyArray<SyntaxExtension>, associations: Readonly<Record<string, string>>): SyntaxCatalogue {
	const catalogue: SyntaxCatalogue = { languages: new Map(), grammars: new Map(), grammarByLanguage: new Map(), injections: new Map(), themes: [], associations, semanticSuperTypes: new Map(), semanticScopes: [] };
	for (const extension of extensions) {
		const contributes = record(record(extension.manifest).contributes);
		for (const item of list(contributes.languages)) {
			const language = record(item), id = text(language.id);
			if (id === null) continue;
			let entry = catalogue.languages.get(id);
			if (entry === undefined) {
				entry = { extensions: [], filenames: [], filenamePatterns: [], firstLines: [], configuration: null };
				catalogue.languages.set(id, entry);
			}
			entry.extensions.push(...strings(language.extensions).map((value) => value.toLowerCase()));
			entry.filenames.push(...strings(language.filenames).map((value) => value.toLowerCase()));
			entry.filenamePatterns.push(...strings(language.filenamePatterns));
			const firstLine = text(language.firstLine);
			if (firstLine !== null) {
				try {
					entry.firstLines.push(new RegExp(firstLine));
				} catch {
					// VS Code ignores a first line pattern JavaScript can't read
				}
			}
			const configuration = text(language.configuration);
			if (configuration !== null) entry.configuration = path.join(extension.path, configuration);
		}
		for (const item of list(contributes.grammars)) {
			const grammar = record(item), scopeName = text(grammar.scopeName), file = text(grammar.path);
			if (scopeName === null || file === null) continue;
			const contribution: GrammarContribution = {
				scopeName,
				path: path.join(extension.path, file),
				language: text(grammar.language),
				embeddedLanguages: stringRecord(grammar.embeddedLanguages),
				tokenTypes: stringRecord(grammar.tokenTypes),
				injectTo: strings(grammar.injectTo),
				balancedBracketScopes: Array.isArray(grammar.balancedBracketScopes) ? strings(grammar.balancedBracketScopes) : ['*'],
				unbalancedBracketScopes: strings(grammar.unbalancedBracketScopes)
			};
			catalogue.grammars.set(scopeName, contribution);
			if (contribution.language !== null) catalogue.grammarByLanguage.set(contribution.language, contribution);
			for (const target of contribution.injectTo) {
				const injected = catalogue.injections.get(target) ?? [];
				injected.push(scopeName);
				catalogue.injections.set(target, injected);
			}
		}
		for (const item of list(contributes.themes)) {
			const theme = record(item), file = text(theme.path), label = text(theme.label) ?? '';
			if (file === null) continue;
			catalogue.themes.push({ id: text(theme.id) ?? label, label, uiTheme: text(theme.uiTheme) ?? 'vs-dark', path: path.join(extension.path, file) });
		}
		for (const item of list(contributes.semanticTokenTypes)) {
			const type = record(item), id = text(type.id), superType = text(type.superType);
			if (id !== null && superType !== null) catalogue.semanticSuperTypes.set(id, superType);
		}
		for (const item of list(contributes.semanticTokenScopes)) {
			const contribution = record(item), language = text(contribution.language);
			for (const [selector, scopes] of Object.entries(record(contribution.scopes))) {
				if (Array.isArray(scopes) && scopes.every((scope) => typeof scope === 'string')) catalogue.semanticScopes.push({ selector, language, scopes });
			}
		}
	}
	return catalogue;
}

/**
 * Choose a file's language as VS Code does: the person's file associations, then exact file names, then file name
 * patterns, then the longest matching extension, then a first line pattern. The longest pattern that matches wins,
 * and where languages tie, the one contributed last.
 */
export function detectLanguage(catalogue: SyntaxCatalogue, filePath: string, firstLine: string): string | null {
	const normalised = filePath.replace(/\\/g, '/'), basename = normalised.substring(normalised.lastIndexOf('/') + 1), lower = basename.toLowerCase();
	const patternMatches = (pattern: string) => globMatches(pattern, pattern.includes('/') ? normalised : basename);
	let best: string | null = null, bestLength = 0;
	for (const [pattern, language] of Object.entries(catalogue.associations).reverse()) {
		if (pattern.length > bestLength && patternMatches(pattern)) {
			best = language;
			bestLength = pattern.length;
		}
	}
	if (best !== null) return best;
	const languages = [...catalogue.languages].reverse();
	for (const [id, language] of languages) {
		if (language.filenames.includes(lower)) return id;
	}
	for (const [id, language] of languages) {
		for (const pattern of language.filenamePatterns) {
			if (pattern.length > bestLength && patternMatches(pattern)) {
				best = id;
				bestLength = pattern.length;
			}
		}
	}
	if (best !== null) return best;
	for (const [id, language] of languages) {
		for (const extension of language.extensions) {
			if (extension.length > bestLength && lower.endsWith(extension)) {
				best = id;
				bestLength = extension.length;
			}
		}
	}
	if (best !== null) return best;
	for (const [id, language] of languages) {
		if (language.firstLines.some((pattern) => pattern.test(firstLine))) return id;
	}
	return null;
}

/** The languages a grammar embeds, by scope, with those of the grammars injected into it. */
function embeddedLanguages(catalogue: SyntaxCatalogue, grammar: GrammarContribution): Readonly<Record<string, string>> {
	const embedded = { ...grammar.embeddedLanguages };
	for (const injected of catalogue.injections.get(grammar.scopeName) ?? []) Object.assign(embedded, catalogue.grammars.get(injected)?.embeddedLanguages);
	return embedded;
}

/** Match a VS Code file glob: `*`, `**`, `?` and `{a,b}`. A pattern with a slash may match any trailing part of the path. */
export function globMatches(pattern: string, value: string) {
	let source = '';
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i];
		if (char === '*') {
			if (pattern[i + 1] === '*') {
				source += pattern[i + 2] === '/' ? '(?:.*/)?' : '.*';
				i += pattern[i + 2] === '/' ? 2 : 1;
			} else {
				source += '[^/]*';
			}
		} else if (char === '?') {
			source += '[^/]';
		} else if (char === '{') {
			const end = pattern.indexOf('}', i);
			if (end < 0) {
				source += '\\{';
				continue;
			}
			source += '(?:' + pattern.substring(i + 1, end).split(',').map(escapeRegExp).join('|') + ')';
			i = end;
		} else {
			source += escapeRegExp(char);
		}
	}
	return new RegExp((pattern.includes('/') && !pattern.startsWith('/') && !pattern.startsWith('**') ? '(?:^|/)' : '^') + source + '$', 'i').test(value);
}


/* The colour theme */

/** Map the shorthand keys of `editor.tokenColorCustomizations` to scopes, as VS Code does. */
const TOKEN_GROUP_SCOPES: Readonly<Record<string, ReadonlyArray<string>>> = {
	comments: ['comment', 'punctuation.definition.comment'],
	strings: ['string', 'meta.embedded.assembly'],
	keywords: ['keyword - keyword.operator', 'keyword.control', 'storage', 'storage.type'],
	numbers: ['constant.numeric'],
	types: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class'],
	functions: ['entity.name.function', 'support.function'],
	variables: ['variable', 'entity.name.variable']
};

/** The editor's text colour under a theme that doesn't set one. */
const DEFAULT_FOREGROUND: Readonly<Record<SyntaxThemeKind, string>> = { dark: '#BBBBBB', light: '#333333', highContrast: '#FFFFFF', highContrastLight: '#292929' };

const UI_THEME_KIND: Readonly<Record<string, SyntaxThemeKind>> = { 'vs': 'light', 'vs-dark': 'dark', 'hc-black': 'highContrast', 'hc-light': 'highContrastLight' };

interface ThemeRule {
	readonly scope?: unknown;
	readonly settings?: unknown;
}

/** Names VS Code's own themes had before it renamed them. Settings may still hold them, and VS Code reads them as the new names. */
const RENAMED_THEMES: Readonly<Record<string, string>> = {
	'Default Dark Modern': 'Dark Modern', 'Default Light Modern': 'Light Modern', 'Default Dark+': 'Dark+', 'Default Light+': 'Light+',
	'Experimental Dark': 'Dark 2026', 'VS Code Dark': 'Dark 2026', 'Experimental Light': 'Light 2026', 'VS Code Light': 'Light 2026'
};

/** Find the theme in use: the first named theme of the kind in use, or failing that the first named theme found. */
export function findTheme(catalogue: SyntaxCatalogue, settings: SyntaxSettings) {
	const byName = (name: string) => catalogue.themes.find((theme) => theme.id === name) ?? catalogue.themes.find((theme) => theme.label === name);
	const named = settings.themeNames.map((name) => byName(name) ?? (name in RENAMED_THEMES ? byName(RENAMED_THEMES[name]) : undefined)).filter((theme) => theme !== undefined);
	return named.find((theme) => UI_THEME_KIND[theme.uiTheme] === settings.themeKind) ?? named[0] ?? null;
}

export interface LoadedTheme {
	readonly textMate: IRawTheme;
	/** Whether the theme, with the person's customisations, turns semantic highlighting on. */
	readonly semanticHighlighting: boolean;
	readonly semanticStyles: SemanticTokenStyles;
}

/**
 * Build the themes VS Code would: for TextMate tokens, the editor's text colour, the theme's rules, then the person's
 * customisations; for semantic tokens, the theme's rules and the person's, falling back to TextMate scopes.
 */
export async function loadTheme(theme: ThemeContribution, settings: SyntaxSettings, catalogue: SyntaxCatalogue): Promise<LoadedTheme> {
	const loaded = await readThemeFile(theme.path, 0);
	const customisations = record(settings.tokenColorCustomizations), scoped = themeSpecific(customisations, theme);
	const rules: ThemeRule[] = [...loaded.rules, ...customisationRules(customisations), ...customisationRules(scoped)];
	const foreground = colourOrNull(loaded.colours['editor.foreground']) ?? DEFAULT_FOREGROUND[settings.themeKind];
	const background = colourOrNull(loaded.colours['editor.background']) ?? undefined;
	const settingsList: IRawTheme['settings'] = [{ settings: { foreground, background } }];
	for (const rule of rules) {
		const scope = rule.scope, values = record(rule.settings);
		if (scope === undefined || scope === null || scope === '' || (typeof scope !== 'string' && !Array.isArray(scope))) continue;
		settingsList.push({
			scope: typeof scope === 'string' ? scope : strings(scope),
			settings: { foreground: colourOrNull(values.foreground) ?? undefined, fontStyle: typeof values.fontStyle === 'string' ? values.fontStyle : undefined }
		});
	}

	const semantic = record(settings.semanticTokenColorCustomizations), semanticScoped = themeSpecific(semantic, theme);
	const semanticRules = [...loaded.semanticRules, ...Object.entries(record(semantic.rules)), ...Object.entries(record(semanticScoped.rules))];
	// The newer setting decides first, then the older one, then the theme
	const enabled = [semanticScoped.enabled, semantic.enabled, scoped.semanticHighlighting, customisations.semanticHighlighting].find((value) => typeof value === 'boolean');
	return {
		textMate: { name: theme.label, settings: settingsList },
		semanticHighlighting: typeof enabled === 'boolean' ? enabled : loaded.semanticHighlighting,
		semanticStyles: new SemanticTokenStyles({ rules: semanticRules, scopeRules: rules }, { superTypes: catalogue.semanticSuperTypes, scopes: catalogue.semanticScopes })
	};
}

interface ThemeFile {
	rules: ThemeRule[];
	colours: Record<string, unknown>;
	semanticHighlighting: boolean;
	semanticRules: [string, unknown][];
}

async function readThemeFile(file: string, depth: number): Promise<ThemeFile> {
	const content = await readFile(file, 'utf8');
	let out: ThemeFile = { rules: [], colours: {}, semanticHighlighting: false, semanticRules: [] };
	if (!file.toLowerCase().endsWith('.json')) {
		addTextMateSettings(out, tmThemeSettings(content, file));
		return out;
	}
	const json = record(parseJsonc(content));
	// The oldest JSON themes hold a TextMate theme's settings and nothing else
	if (Array.isArray(json.settings)) {
		addTextMateSettings(out, json.settings.map(record));
		return out;
	}
	const include = text(json.include);
	if (include !== null && depth < 8) out = await readThemeFile(path.join(path.dirname(file), include), depth + 1);
	out.colours = { ...out.colours, ...record(json.colors) };
	out.semanticHighlighting = out.semanticHighlighting || json.semanticHighlighting === true;
	if (Array.isArray(json.tokenColors)) {
		out.rules = out.rules.concat(json.tokenColors.map(record));
	} else if (typeof json.tokenColors === 'string') {
		const tokenColors = path.join(path.dirname(file), json.tokenColors);
		addTextMateSettings(out, tmThemeSettings(await readFile(tokenColors, 'utf8'), tokenColors));
	}
	out.semanticRules = out.semanticRules.concat(Object.entries(record(json.semanticTokenColors)));
	return out;
}

/** Read the settings of a theme in TextMate's own format, a property list. */
function tmThemeSettings(content: string, file: string): ThemeRule[] {
	const parsed = record(parseRawGrammar(content, file));
	return list(parsed.settings).map(record);
}

/** Add a TextMate theme's settings: its rules, and the editor's text colour, which its rule without a scope holds. */
function addTextMateSettings(theme: ThemeFile, settings: ThemeRule[]) {
	for (const rule of settings) {
		theme.rules.push(rule);
		const foreground = record(rule.settings).foreground;
		if (!rule.scope && typeof foreground === 'string') theme.colours['editor.foreground'] = foreground;
	}
}

function customisationRules(customisations: Record<string, unknown>): ThemeRule[] {
	const rules: ThemeRule[] = [];
	for (const [group, scopes] of Object.entries(TOKEN_GROUP_SCOPES)) {
		const value = customisations[group];
		if (typeof value === 'string') rules.push({ scope: scopes, settings: { foreground: value } });
		else if (value !== null && typeof value === 'object') rules.push({ scope: scopes, settings: value });
	}
	return rules.concat(list(customisations.textMateRules).map(record));
}

/**
 * The parts of a customisation setting for this theme, from its `[Theme Name]` keys, merged as VS Code merges them:
 * lists join, and other values from a later key replace earlier ones, except false or empty ones, which VS Code skips.
 * Several names and `*` wildcards are allowed.
 */
function themeSpecific(customisations: Record<string, unknown>, theme: ThemeContribution) {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(customisations)) {
		if (!key.startsWith('[') || value === null || typeof value !== 'object' || Array.isArray(value)) continue;
		const names = [...key.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]);
		for (const name of names) {
			const pattern = new RegExp('^' + name.split('*').map(escapeRegExp).join('.*') + '$');
			if (!pattern.test(theme.id) && !pattern.test(theme.label)) continue;
			for (const [subkey, override] of Object.entries(<Record<string, unknown>>value)) {
				const original = out[subkey];
				if (Array.isArray(original) && Array.isArray(override)) out[subkey] = original.concat(override);
				else if (override) out[subkey] = override;
			}
		}
	}
	return out;
}


/* Loading */

let onigLib: Promise<IOnigLib> | null = null;

function loadOnigLib() {
	if (onigLib === null) {
		const loading = readFile(require.resolve('vscode-oniguruma/release/onig.wasm')).then(async (wasm) => {
			await loadWASM(wasm);
			return { createOnigScanner, createOnigString };
		});
		onigLib = loading;
		// Try again when the highlighter next loads
		loading.catch(() => {
			if (onigLib === loading) onigLib = null;
		});
	}
	return onigLib;
}

interface HighlightState {
	readonly catalogue: SyntaxCatalogue;
	readonly settings: SyntaxSettings;
	readonly registry: Registry;
	readonly semantic: { readonly enabled: boolean, readonly styles: SemanticTokenStyles };
	/** Language ids by the number a token carries. */
	readonly languageIds: string[];
	grammarFor: (language: string) => Promise<IGrammar | null>;
	languageNumber: (language: string) => number;
	bracketPairs: (language: string) => Promise<ReadonlyArray<BracketPair>>;
}

async function loadState(environment: SyntaxEnvironment, catalogue: SyntaxCatalogue, report: Report): Promise<HighlightState | null> {
	const settings = environment.settings();
	const theme = findTheme(catalogue, settings);
	if (theme === null) {
		report('theme', settings.themeNames.length === 0
			? 'No colour theme is set, so the Compare view shows code without syntax colours.'
			: 'No installed extension contributes the colour theme ' + settings.themeNames.map((name) => '"' + name + '"').join(' or ') + ', so the Compare view shows code without syntax colours. In a remote window, a theme installed only on the local machine can\'t be read.');
		return null;
	}
	let loaded: LoadedTheme;
	try {
		loaded = await loadTheme(theme, settings, catalogue);
	} catch (error) {
		report('theme', 'Unable to read the colour theme "' + theme.label + '" from ' + theme.path + ', so the Compare view shows code without syntax colours: ' + errorText(error), true);
		return null;
	}
	const onigLib = loadOnigLib();
	/** Grammars that couldn't be read, which are reported already, so loading them needn't be. */
	const unreadable = new Set<string>();
	onigLib.catch((error: unknown) => report('onig', 'Unable to load the regular expression engine that syntax colours need, so the Compare view shows code without them: ' + errorText(error), true));
	const registry = new Registry({
		onigLib,
		theme: loaded.textMate,
		loadGrammar: async (scopeName) => {
			const grammar = catalogue.grammars.get(scopeName);
			if (grammar === undefined) return null;
			try {
				return parseRawGrammar(await readFile(grammar.path, 'utf8'), grammar.path) as IRawGrammar;
			} catch (error) {
				unreadable.add(scopeName);
				report('grammar\u0000' + scopeName, 'Unable to read the grammar ' + scopeName + ' from ' + grammar.path + ', so the Compare view shows code that uses it without syntax colours: ' + errorText(error), true);
				return null;
			}
		},
		// A grammar injected into "source" is injected into "source.js" too
		getInjections: (scopeName) => {
			const parts = scopeName.split('.'), injections: string[] = [];
			for (let i = 1; i <= parts.length; i++) injections.push(...(catalogue.injections.get(parts.slice(0, i).join('.')) ?? []));
			return injections;
		}
	});
	const languageIds: string[] = [''], grammars = new Map<string, Promise<IGrammar | null>>(), brackets = new Map<string, Promise<ReadonlyArray<BracketPair>>>();
	const languageNumber = (language: string) => {
		let index = languageIds.indexOf(language);
		if (index < 0 && languageIds.length < 256) index = languageIds.push(language) - 1;
		return Math.max(0, index);
	};
	return {
		catalogue,
		settings,
		registry,
		semantic: { enabled: loaded.semanticHighlighting, styles: loaded.semanticStyles },
		languageIds,
		languageNumber,
		grammarFor(language) {
			let grammar = grammars.get(language);
			if (grammar === undefined) {
				const contribution = catalogue.grammarByLanguage.get(language);
				grammar = contribution === undefined ? Promise.resolve(null) : registry.loadGrammarWithConfiguration(contribution.scopeName, languageNumber(language), {
					embeddedLanguages: Object.fromEntries(Object.entries(embeddedLanguages(catalogue, contribution)).map(([scope, id]) => [scope, languageNumber(id)])),
					tokenTypes: Object.fromEntries(Object.entries(contribution.tokenTypes).map(([scope, type]) => [scope, type === 'comment' ? 1 : type === 'string' ? 2 : 0])),
					balancedBracketSelectors: [...contribution.balancedBracketScopes],
					unbalancedBracketSelectors: [...contribution.unbalancedBracketScopes]
				}).catch((error: unknown) => {
					if (!unreadable.has(contribution.scopeName)) report('language\u0000' + language, 'Unable to load the grammar for ' + language + ', so the Compare view shows its code without syntax colours: ' + errorText(error), true);
					return null;
				});
				grammars.set(language, grammar);
			}
			return grammar;
		},
		bracketPairs(language) {
			let pairs = brackets.get(language);
			if (pairs === undefined) {
				pairs = readBracketPairs(catalogue.languages.get(language)?.configuration ?? null, (configuration, error) => report('brackets\u0000' + language, 'Unable to read the language configuration for ' + language + ' from ' + configuration + ', so the Compare view doesn\'t colour its bracket pairs: ' + errorText(error), true));
				brackets.set(language, pairs);
			}
			return pairs;
		}
	};
}

interface BracketPair {
	readonly open: string;
	readonly close: string;
	/** Whether the editor colours the pair. Pairs it doesn't colour still pair up, but don't nest the ones it does. */
	readonly colorized: boolean;
}

/**
 * A language's bracket pairs, as the editor reads them: its `brackets` and `colorizedBracketPairs`. Without the
 * latter, every bracket pair but `<` and `>` is coloured, as `<` is often a comparison.
 */
async function readBracketPairs(configuration: string | null, failed: (configuration: string, error: unknown) => void): Promise<ReadonlyArray<BracketPair>> {
	if (configuration === null) return [];
	try {
		const json = record(parseJsonc(await readFile(configuration, 'utf8')));
		const valid = (pairs: unknown) => list(pairs).filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[0] !== '' && pair[1] !== '');
		const brackets = valid(json.brackets);
		const colorized = Array.isArray(json.colorizedBracketPairs) ? valid(json.colorizedBracketPairs) : brackets.filter((pair) => !(pair[0] === '<' && pair[1] === '>'));
		const pairs: BracketPair[] = [];
		for (const [open, close] of [...brackets, ...colorized]) {
			if (pairs.some((pair) => pair.open === open && pair.close === close)) continue;
			pairs.push({ open, close, colorized: colorized.some((pair) => pair[0] === open && pair[1] === close) });
		}
		return pairs;
	} catch (error) {
		failed(configuration, error);
		return [];
	}
}


/* Tokens and brackets */

const TOKEN_TYPE_OTHER = 0;

interface OpenBracket {
	readonly text: string;
	readonly colorized: boolean;
	readonly language: number;
	readonly line: number;
	readonly start: number;
}

/**
 * Turn each line's TextMate tokens into [start, style] pairs, colouring brackets by how deeply they nest. As in the
 * editor, a closing bracket closes the nearest open bracket it pairs with, and a bracket left without its partner
 * is marked unexpected.
 */
class BracketTracker {
	private readonly open: OpenBracket[] = [];
	/** Opening brackets passed over by a bracket that closed one further out. */
	private readonly unclosed: OpenBracket[] = [];

	/**
	 * @param languages Bracket pairs by the language number tokens carry. Empty when brackets aren't coloured.
	 * @param independent Whether each kind of bracket counts its own nesting levels.
	 */
	constructor(private readonly languages: ReadonlyMap<number, ReadonlyArray<BracketPair>>, private readonly independent: boolean) { }

	public encode(lineIndex: number, line: string, tokens: Uint32Array) {
		const out: number[] = [];
		const push = (start: number, style: number) => {
			if (out.length > 0 && out[out.length - 1] === style) return;
			if (out.length > 0 && out[out.length - 2] === start) {
				out[out.length - 1] = style;
				return;
			}
			out.push(start, style);
		};
		for (let i = 0; i < tokens.length; i += 2) {
			const start = tokens[i], end = i + 2 < tokens.length ? tokens[i + 2] : line.length, metadata = tokens[i + 1];
			const style = packSyntaxStyle((metadata & 0xff8000) >>> 15, (metadata & 0x7800) >>> 11, 0);
			const language = metadata & 0xff, type = (metadata & 0x300) >>> 8, balanced = (metadata & 0x400) !== 0;
			push(start, style);
			const pairs = type === TOKEN_TYPE_OTHER && balanced ? this.languages.get(language) : undefined;
			if (pairs === undefined) continue;
			let at = start;
			while (at < end) {
				const found = findBracket(line, at, end, pairs);
				if (found === null) break;
				const bracket = found.opening ? this.opened(found.text, language, pairs, lineIndex, found.start) : this.closed(found.text, language, pairs);
				push(found.start, withBracket(style, bracket));
				if (found.end < end) push(found.end, style);
				at = found.end;
			}
		}
		return out;
	}

	/**
	 * Mark the opening brackets that nothing closed as unexpected, in the lines `encode` returned.
	 * @param whole Whether every line of the file was encoded, so the brackets still open are known to stay open.
	 */
	public markUnclosed(encoded: number[][], lines: ReadonlyArray<string>, whole: boolean) {
		for (const bracket of whole ? [...this.unclosed, ...this.open] : this.unclosed) {
			const pairs = encoded[bracket.line], length = lines[bracket.line].length, out: number[] = [];
			const push = (start: number, style: number) => {
				if (out.length === 0 || out[out.length - 1] !== style) out.push(start, style);
			};
			for (let i = 0; i < pairs.length; i += 2) {
				const from = pairs[i], to = i + 2 < pairs.length ? pairs[i + 2] : length, style = pairs[i + 1];
				const start = Math.max(from, bracket.start), end = Math.min(to, bracket.start + bracket.text.length);
				if (start >= end) {
					push(from, style);
					continue;
				}
				if (from < start) push(from, style);
				push(start, withBracket(style, SYNTAX_UNEXPECTED_BRACKET));
				if (end < to) push(end, style);
			}
			encoded[bracket.line] = out;
		}
	}

	/** How many coloured brackets are open, or with independent levels, how many of this kind. */
	private depth(open: string) {
		return this.open.filter((entry) => entry.colorized && (!this.independent || entry.text === open)).length;
	}

	/**
	 * The bracket field of an opening bracket: one more than its nesting level, or 0 for a bracket of a pair the editor
	 * doesn't colour. Only coloured pairs count towards the level.
	 */
	private opened(text: string, language: number, pairs: ReadonlyArray<BracketPair>, line: number, start: number) {
		const colorized = pairs.some((pair) => pair.open === text && pair.colorized), level = this.depth(text);
		this.open.push({ text, colorized, language, line, start });
		return colorized ? level % SYNTAX_BRACKET_LEVELS + 1 : 0;
	}

	/** The bracket field of a closing bracket: that of the bracket it closes, or the unexpected marker when it closes none. */
	private closed(text: string, language: number, pairs: ReadonlyArray<BracketPair>) {
		for (let i = this.open.length - 1; i >= 0; i--) {
			const entry = this.open[i];
			const pair = entry.language === language ? pairs.find((candidate) => candidate.open === entry.text && candidate.close === text) : undefined;
			if (pair === undefined) continue;
			this.unclosed.push(...this.open.splice(i).slice(1));
			return pair.colorized ? this.depth(entry.text) % SYNTAX_BRACKET_LEVELS + 1 : 0;
		}
		return SYNTAX_UNEXPECTED_BRACKET;
	}
}

function withBracket(style: number, bracket: number) {
	const { colour, fontStyle } = unpackSyntaxStyle(style);
	return packSyntaxStyle(colour, fontStyle, bracket);
}

/**
 * Find the next bracket in part of a line, the longest at its place, whatever its case. As in the editor, a bracket
 * that starts or ends with a letter, such as `begin`, must start or end a word there.
 */
function findBracket(line: string, from: number, to: number, pairs: ReadonlyArray<BracketPair>) {
	const wordAt = (index: number) => index >= 0 && index < line.length && /\w/.test(line[index]);
	for (let at = from; at < to; at++) {
		let best: { start: number, end: number, text: string, opening: boolean } | null = null;
		for (const pair of pairs) {
			for (const opening of [true, false]) {
				const value = opening ? pair.open : pair.close, end = at + value.length;
				if (end > to || (best !== null && value.length <= best.end - best.start)) continue;
				if (line.substring(at, end).toLowerCase() !== value.toLowerCase()) continue;
				if (/^[\w ]/.test(value) && wordAt(at - 1) === wordAt(at)) continue;
				if (/[\w ]$/.test(value) && wordAt(end - 1) === wordAt(end)) continue;
				best = { start: at, end, text: value, opening };
			}
		}
		if (best !== null) return best;
	}
	return null;
}


/* Reading contribution files */

/** Parse JSON that may hold comments and trailing commas, as VS Code's own files do. */
export function parseJsonc(content: string): unknown {
	let out = '', i = 0;
	while (i < content.length) {
		const char = content[i];
		if (char === '"') {
			let end = i + 1;
			while (end < content.length && content[end] !== '"') end += content[end] === '\\' ? 2 : 1;
			out += content.substring(i, end + 1);
			i = end + 1;
		} else if (char === '/' && content[i + 1] === '/') {
			while (i < content.length && content[i] !== '\n') i++;
		} else if (char === '/' && content[i + 1] === '*') {
			const end = content.indexOf('*/', i + 2);
			i = end < 0 ? content.length : end + 2;
		} else {
			if (char === '}' || char === ']') {
				// A comma before a closing bracket is a trailing one. It can't be part of a string, as a string ends in its quote
				let end = out.length;
				while (end > 0 && /\s/.test(out[end - 1])) end--;
				if (out[end - 1] === ',') out = out.substring(0, end - 1);
			}
			out += char;
			i++;
		}
	}
	return JSON.parse(out);
}

function errorText(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function colourOrNull(value: unknown) {
	return typeof value === 'string' && /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? value : null;
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? <Record<string, unknown>>value : {};
}

function list(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function text(value: unknown) {
	return typeof value === 'string' ? value : null;
}

function strings(value: unknown) {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : typeof value === 'string' ? [value] : [];
}

function stringRecord(value: unknown): Record<string, string> {
	return Object.fromEntries(Object.entries(record(value)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
