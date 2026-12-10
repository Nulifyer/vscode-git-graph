import { packSyntaxStyle, unpackSyntaxStyle } from './utils/compareModel';

/* How VS Code's editor styles semantic tokens: the theme's `semanticTokenColors` and the person's rules first, then
 * for anything those leave unset, the TextMate scopes each token type stands for, looked up in the theme's rules. */

/** A file's semantic tokens, as a semantic tokens provider gives them. */
export interface SemanticTokens {
	/** The legend: token type and modifier names, by the indexes tokens carry. */
	readonly types: ReadonlyArray<string>;
	readonly modifiers: ReadonlyArray<string>;
	/** Five numbers per token: line delta, start delta, length, type index and modifier bits. */
	readonly data: ArrayLike<number>;
	/** The document's language, which `:language` selectors match. */
	readonly language: string;
	/** The document's text the tokens are for. A token only colours a line that still reads the same. */
	readonly lines: ReadonlyArray<string>;
}

/** A semantic token's style. Properties left unset keep the TextMate style. */
export interface SemanticStyle {
	readonly foreground?: string;
	readonly bold?: boolean;
	readonly italic?: boolean;
	readonly underline?: boolean;
	readonly strikethrough?: boolean;
}

/** What extensions contribute to semantic token styling. */
export interface SemanticContributions {
	/** The super type of each token type extensions add, by type. */
	readonly superTypes: ReadonlyMap<string, string>;
	/** Selectors and the TextMate scopes they stand for, in the order extensions give them. */
	readonly scopes: ReadonlyArray<SemanticScopeContribution>;
}

export interface SemanticScopeContribution {
	readonly selector: string;
	readonly language: string | null;
	/** Each a space separated scope path. */
	readonly scopes: ReadonlyArray<string>;
}

export interface SemanticTheme {
	/** The theme's `semanticTokenColors`, then the person's rules, as selector and value pairs. */
	readonly rules: ReadonlyArray<readonly [string, unknown]>;
	/** The theme's TextMate rules, then the person's, which default styles look scopes up in. */
	readonly scopeRules: ReadonlyArray<{ readonly scope?: unknown, readonly settings?: unknown }>;
}

/** The TextMate scopes VS Code gives each token type and modifier set, for themes without a semantic rule for it. */
const DEFAULT_SCOPES: ReadonlyArray<readonly [string, ReadonlyArray<ReadonlyArray<string>>]> = [
	['comment', [['comment']]],
	['string', [['string']]],
	['keyword', [['keyword.control']]],
	['number', [['constant.numeric']]],
	['regexp', [['constant.regexp']]],
	['operator', [['keyword.operator']]],
	['namespace', [['entity.name.namespace']]],
	['type', [['entity.name.type'], ['support.type']]],
	['struct', [['entity.name.type.struct']]],
	['class', [['entity.name.type.class'], ['support.class']]],
	['interface', [['entity.name.type.interface']]],
	['enum', [['entity.name.type.enum']]],
	['typeParameter', [['entity.name.type.parameter']]],
	['function', [['entity.name.function'], ['support.function']]],
	['method', [['entity.name.function.member'], ['support.function']]],
	['macro', [['entity.name.function.preprocessor']]],
	['variable', [['variable.other.readwrite'], ['entity.name.variable']]],
	['parameter', [['variable.parameter']]],
	['property', [['variable.other.property']]],
	['enumMember', [['variable.other.enummember']]],
	['event', [['variable.other.event']]],
	['decorator', [['entity.name.decorator'], ['entity.name.function']]],
	['variable.readonly', [['variable.other.constant']]],
	['property.readonly', [['variable.other.constant.property']]],
	['type.defaultLibrary', [['support.type']]],
	['class.defaultLibrary', [['support.class']]],
	['interface.defaultLibrary', [['support.class']]],
	['variable.defaultLibrary', [['support.variable'], ['support.other.variable']]],
	['variable.defaultLibrary.readonly', [['support.constant']]],
	['property.defaultLibrary', [['support.variable.property']]],
	['property.defaultLibrary.readonly', [['support.constant.property']]],
	['function.defaultLibrary', [['support.function']]],
	['member.defaultLibrary', [['support.function']]]
];

/** Token types VS Code itself gives a super type. */
const DEFAULT_SUPER_TYPES: ReadonlyArray<readonly [string, string]> = [['member', 'method']];

interface Selector {
	readonly type: string;
	readonly modifiers: ReadonlyArray<string>;
	readonly language: string | null;
}

type ScopeMatcher = (scopes: ReadonlyArray<string>) => number;

interface ScopeRule {
	readonly matcher: ScopeMatcher;
	readonly foreground: string | null;
	readonly fontStyle: string | null;
}

type StyleProperty = 'bold' | 'italic' | 'underline' | 'strikethrough';
const STYLE_PROPERTIES: ReadonlyArray<StyleProperty> = ['bold', 'italic', 'underline', 'strikethrough'];
const FONT_BITS: Readonly<Record<StyleProperty, number>> = { italic: 1, bold: 2, underline: 4, strikethrough: 8 };

/** Styles semantic tokens for one colour theme, as VS Code's editor does. */
export class SemanticTokenStyles {
	private readonly rules: { selector: Selector, style: SemanticStyle }[] = [];
	private readonly defaults: { selector: Selector, probes: ReadonlyArray<ReadonlyArray<string>> }[] = [];
	private readonly scopeRules: ScopeRule[];
	private readonly superTypes: Map<string, string>;
	private readonly cache = new Map<string, SemanticStyle | null>();

	constructor(theme: SemanticTheme, contributions: SemanticContributions) {
		for (const [selector, value] of theme.rules) {
			const style = ruleStyle(value);
			if (style !== null) this.rules.push({ selector: parseSelector(selector, null), style });
		}
		for (const [selector, probes] of DEFAULT_SCOPES) this.defaults.push({ selector: parseSelector(selector, null), probes });
		for (const contribution of contributions.scopes) {
			this.defaults.push({ selector: parseSelector(contribution.selector, contribution.language), probes: contribution.scopes.map((scope) => scope.split(' ')) });
		}
		this.superTypes = new Map([...DEFAULT_SUPER_TYPES, ...contributions.superTypes]);
		this.scopeRules = theme.scopeRules.map((rule) => {
			const settings = record(rule.settings);
			return {
				matcher: scopeMatcher(rule.scope, rule.settings),
				foreground: typeof settings.foreground === 'string' && settings.foreground !== '' ? settings.foreground : null,
				fontStyle: typeof settings.fontStyle === 'string' ? settings.fontStyle : null
			};
		});
	}

	/** The style of a token, or null when nothing styles it and it keeps its TextMate style. */
	public style(type: string, modifiers: ReadonlyArray<string>, language: string): SemanticStyle | null {
		const key = type + '\u0000' + modifiers.join('.') + '\u0000' + language;
		let style = this.cache.get(key);
		if (style === undefined) {
			style = this.resolve(type, modifiers, language);
			this.cache.set(key, style);
		}
		return style;
	}

	private resolve(type: string, modifiers: ReadonlyArray<string>, language: string): SemanticStyle | null {
		const result: { -readonly [K in keyof SemanticStyle]: SemanticStyle[K] } = {};
		const score: Record<keyof SemanticStyle, number> = { foreground: -1, bold: -1, italic: -1, underline: -1, strikethrough: -1 };
		const take = (matchScore: number, style: SemanticStyle) => {
			if (style.foreground !== undefined && score.foreground <= matchScore) {
				score.foreground = matchScore;
				result.foreground = style.foreground;
			}
			for (const property of STYLE_PROPERTIES) {
				if (style[property] !== undefined && score[property] <= matchScore) {
					score[property] = matchScore;
					result[property] = style[property];
				}
			}
		};
		for (const rule of this.rules) {
			const matchScore = this.match(rule.selector, type, modifiers, language);
			if (matchScore >= 0) take(matchScore, rule.style);
		}
		// What the rules set stays; defaults only fill in the rest
		for (const key of Object.keys(score) as (keyof SemanticStyle)[]) {
			if (score[key] !== -1) score[key] = Number.MAX_VALUE;
		}
		for (const rule of this.defaults) {
			const matchScore = this.match(rule.selector, type, modifiers, language);
			if (matchScore < 0) continue;
			const style = this.resolveScopes(rule.probes);
			if (style !== null) take(matchScore, style);
		}
		return Object.keys(result).length > 0 ? result : null;
	}

	/** How well a selector fits a token: more for a closer type, each modifier and a language, or -1 when it doesn't. */
	private match(selector: Selector, type: string, modifiers: ReadonlyArray<string>, language: string) {
		if (selector.type === '') return -1;
		let score = 0;
		if (selector.language !== null) {
			if (selector.language !== language) return -1;
			score += 10;
		}
		if (selector.type !== '*') {
			const level = this.hierarchy(type).indexOf(selector.type);
			if (level < 0) return -1;
			score += 100 - level;
		}
		if (selector.modifiers.some((modifier) => !modifiers.includes(modifier))) return -1;
		return score + selector.modifiers.length * 100;
	}

	private hierarchy(type: string) {
		const types = [type];
		let superType = this.superTypes.get(type);
		while (superType !== undefined && !types.includes(superType)) {
			types.push(superType);
			superType = this.superTypes.get(superType);
		}
		return types;
	}

	/** The theme's style for the first scope path that any of its TextMate rules style. */
	private resolveScopes(probes: ReadonlyArray<ReadonlyArray<string>>): SemanticStyle | null {
		for (const probe of probes) {
			let foreground: string | null = null, fontStyle: string | null = null, foregroundScore = -1, fontStyleScore = -1;
			for (const rule of this.scopeRules) {
				const matchScore = rule.matcher(probe);
				if (matchScore < 0) continue;
				if (matchScore >= foregroundScore && rule.foreground !== null) {
					foreground = rule.foreground;
					foregroundScore = matchScore;
				}
				if (matchScore >= fontStyleScore && rule.fontStyle !== null) {
					fontStyle = rule.fontStyle;
					fontStyleScore = matchScore;
				}
			}
			if (foreground !== null || fontStyle !== null) return settingsStyle(foreground, fontStyle);
		}
		return null;
	}
}

/**
 * Lay a file's semantic tokens over its TextMate styles, as the editor does: each property a token's style sets
 * replaces the TextMate one, and the rest stay, as do bracket levels.
 * @param file Per line, [start column, style] pairs. Lines the tokens colour are replaced.
 * @param lines The file's lines, which the tokens' document must still match.
 * @param colours The colour map styles index into. Colours the tokens need are added to it.
 */
export function applySemanticTokens(file: number[][], lines: ReadonlyArray<string>, tokens: SemanticTokens, styles: SemanticTokenStyles, colours: (string | null)[]) {
	const overrides = new Map<number, Override | null>(), ranges = new Map<number, Range[]>();
	const override = (type: number, modifierBits: number) => {
		const key = type * 0x100000000 + modifierBits;
		let value = overrides.get(key);
		if (value === undefined) {
			value = semanticOverride(styles, tokens, type, modifierBits, colours);
			overrides.set(key, value);
		}
		return value;
	};
	let line = 0, start = 0;
	for (let i = 0; i + 4 < tokens.data.length; i += 5) {
		if (tokens.data[i] !== 0) {
			line += tokens.data[i];
			start = 0;
		}
		start += tokens.data[i + 1];
		const value = override(tokens.data[i + 3], tokens.data[i + 4]);
		if (value === null || line >= file.length || !sameLine(lines[line], tokens.lines[line])) continue;
		const list = ranges.get(line) ?? [];
		list.push({ start, end: start + tokens.data[i + 2], override: value });
		ranges.set(line, list);
	}
	for (const [index, list] of ranges) {
		if (file[index].length > 0) file[index] = overlayLine(file[index], lineLength(lines[index]), list);
	}
}

interface Override {
	/** The colour index to use, or -1 to keep the TextMate colour. */
	readonly colour: number;
	/** Font style bits the token sets, and their values. */
	readonly fontMask: number;
	readonly fontBits: number;
}

interface Range {
	readonly start: number;
	readonly end: number;
	readonly override: Override;
}

/** Most colours a style can index. */
const MAX_COLOURS = 0x200;

function semanticOverride(styles: SemanticTokenStyles, tokens: SemanticTokens, type: number, modifierBits: number, colours: (string | null)[]): Override | null {
	const typeName = tokens.types[type];
	if (typeName === undefined) return null;
	const modifiers: string[] = [];
	for (let index = 0, bits = modifierBits; bits > 0; index++, bits >>>= 1) {
		if (index >= tokens.modifiers.length) {
			modifiers.push('not-in-legend');
			break;
		}
		if ((bits & 1) !== 0) modifiers.push(tokens.modifiers[index]);
	}
	const style = styles.style(typeName, modifiers, tokens.language);
	if (style === null) return null;
	let colour = -1, fontMask = 0, fontBits = 0;
	const foreground = style.foreground === undefined ? null : normaliseColour(style.foreground);
	if (foreground !== null) {
		colour = colours.indexOf(foreground);
		if (colour < 0 && colours.length < MAX_COLOURS) colour = colours.push(foreground) - 1;
	}
	for (const property of STYLE_PROPERTIES) {
		if (style[property] === undefined) continue;
		fontMask |= FONT_BITS[property];
		if (style[property]) fontBits |= FONT_BITS[property];
	}
	return colour < 0 && fontMask === 0 ? null : { colour, fontMask, fontBits };
}

/** One line's pairs with its semantic token ranges laid over them. */
function overlayLine(pairs: ReadonlyArray<number>, length: number, ranges: ReadonlyArray<Range>) {
	const points = new Set<number>([0]);
	for (let i = 0; i < pairs.length; i += 2) points.add(pairs[i]);
	for (const range of ranges) {
		points.add(range.start);
		points.add(range.end);
	}
	const out: number[] = [];
	let pair = 0, range = 0;
	for (const at of [...points].filter((point) => point < length).sort((a, b) => a - b)) {
		while (pair + 2 < pairs.length && pairs[pair + 2] <= at) pair += 2;
		while (range < ranges.length && ranges[range].end <= at) range++;
		let style = pairs[pair + 1];
		if (range < ranges.length && ranges[range].start <= at) {
			const { colour, fontMask, fontBits } = ranges[range].override, base = unpackSyntaxStyle(style);
			style = packSyntaxStyle(colour < 0 ? base.colour : colour, base.fontStyle & ~fontMask | fontBits, base.bracket);
		}
		if (out.length === 0 || out[out.length - 1] !== style) out.push(at, style);
	}
	return out;
}

function lineLength(line: string) {
	return line.endsWith('\r') ? line.length - 1 : line.length;
}

/** Whether a line shown still reads as the document's line, ignoring a carriage return the diff keeps. */
function sameLine(shown: string | undefined, document: string | undefined) {
	return shown !== undefined && document !== undefined && (shown === document || shown === document + '\r');
}


/* Selectors and rules */

/** Read `type.modifier.modifier:language`; `*` stands for any type. */
function parseSelector(value: string, language: string | null): Selector {
	let end = value.length;
	const modifiers: string[] = [];
	for (let i = value.length - 1; i >= 0; i--) {
		if (value[i] !== ':' && value[i] !== '.') continue;
		const segment = value.substring(i + 1, end);
		end = i;
		if (value[i] === ':') language = segment;
		else modifiers.push(segment);
	}
	return { type: value.substring(0, end), modifiers, language };
}

/** A `semanticTokenColors` value: a colour, or an object of colour and font style. */
function ruleStyle(value: unknown): SemanticStyle | null {
	if (typeof value === 'string') return settingsStyle(value, null);
	const settings = record(value);
	const flag = (name: string) => (typeof settings[name] === 'boolean' ? <boolean>settings[name] : undefined);
	const foreground = typeof settings.foreground === 'string' ? settings.foreground : null, fontStyle = typeof settings.fontStyle === 'string' ? settings.fontStyle : null;
	if (foreground === null && fontStyle === null && STYLE_PROPERTIES.every((property) => flag(property) === undefined)) return null;
	return settingsStyle(foreground, fontStyle, { bold: flag('bold'), italic: flag('italic'), underline: flag('underline'), strikethrough: flag('strikethrough') });
}

/** A style from a colour and a TextMate font style, which sets every font property when given. */
function settingsStyle(foreground: string | null, fontStyle: string | null, flags: Partial<Record<StyleProperty, boolean | undefined>> = {}): SemanticStyle {
	const style: { -readonly [K in keyof SemanticStyle]: SemanticStyle[K] } = {};
	if (foreground !== null && normaliseColour(foreground) !== null) style.foreground = foreground;
	if (fontStyle !== null) {
		for (const property of STYLE_PROPERTIES) style[property] = fontStyle.includes(property);
	} else {
		for (const property of STYLE_PROPERTIES) {
			if (flags[property] !== undefined) style[property] = flags[property];
		}
	}
	return style;
}

/** Upper case `#RRGGBB`, or `#RRGGBBAA` when not opaque, as the editor's colour map holds colours. */
function normaliseColour(value: string) {
	const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
	if (match === null) return null;
	let hex = match[1].toUpperCase();
	if (hex.length <= 4) hex = [...hex].map((digit) => digit + digit).join('');
	if (hex.length === 8 && hex.endsWith('FF')) hex = hex.substring(0, 6);
	return '#' + hex;
}

/** Match a scope path against a TextMate rule's scope selectors, scoring as VS Code does, or -1 when none match. */
function scopeMatcher(scope: unknown, settings: unknown): ScopeMatcher {
	if (settings === undefined || settings === null || (typeof scope !== 'string' && !Array.isArray(scope)) || scope.length === 0) return () => -1;
	const matchers: ScopeMatcher[] = [];
	for (const selector of typeof scope === 'string' ? [scope] : scope) {
		if (typeof selector === 'string') matchers.push(...parseScopeSelector(selector));
	}
	return matchers.length === 0 ? () => -1 : (scopes) => Math.max(...matchers.map((matcher) => matcher(scopes)));
}

/** Parse comma separated scope selectors, each a conjunction of scope paths, `-` negations and bracketed groups. */
function parseScopeSelector(selector: string): ScopeMatcher[] {
	const tokens = selector.match(/([LR]:|[\w.:][\w.:-]*|[,|\-()])/g) ?? [];
	let at = 0;
	const next = () => tokens[++at] as string | undefined, current = () => tokens[at] as string | undefined;
	const isIdentifier = (token: string | undefined): token is string => token !== undefined && /[\w.:]+/.test(token);

	const operand = (): ScopeMatcher | null => {
		const token = current();
		if (token === '-') {
			next();
			const negated = operand();
			return negated === null ? null : (scopes) => (negated(scopes) < 0 ? 0 : -1);
		}
		if (token === '(') {
			next();
			const inner = innerExpression();
			if (current() === ')') next();
			return inner;
		}
		if (isIdentifier(token)) {
			const identifiers: string[] = [];
			for (let value = current(); isIdentifier(value); value = next()) identifiers.push(value);
			return (scopes) => nameMatcher(identifiers, scopes);
		}
		return null;
	};
	const conjunction = (): ScopeMatcher | null => {
		const matchers: ScopeMatcher[] = [];
		for (let matcher = operand(); matcher !== null; matcher = operand()) matchers.push(matcher);
		if (matchers.length === 0) return null;
		return (scopes) => {
			let min = matchers[0](scopes);
			for (let i = 1; min >= 0 && i < matchers.length; i++) min = Math.min(min, matchers[i](scopes));
			return min;
		};
	};
	const innerExpression = (): ScopeMatcher | null => {
		const matchers: ScopeMatcher[] = [];
		for (let matcher = conjunction(); matcher !== null; matcher = conjunction()) {
			matchers.push(matcher);
			if (current() !== '|' && current() !== ',') break;
			while (current() === '|' || current() === ',') next();
		}
		return matchers.length === 0 ? null : (scopes) => Math.max(...matchers.map((matcher) => matcher(scopes)));
	};

	const out: ScopeMatcher[] = [];
	while (current() !== undefined) {
		if (/^[LR]:$/.test(current()!)) next();
		const matcher = conjunction();
		if (matcher !== null) out.push(matcher);
		if (current() !== ',') break;
		next();
	}
	return out;
}

/** Whether every identifier names one of the scopes or a parent of it, scored by the deepest such scope. */
function nameMatcher(identifiers: ReadonlyArray<string>, scopes: ReadonlyArray<string>) {
	if (scopes.length < identifiers.length) return -1;
	let score = -1;
	for (const identifier of identifiers) {
		let found = false;
		for (let i = scopes.length - 1; i >= 0; i--) {
			if (scopes[i] === identifier || (scopes[i].startsWith(identifier) && scopes[i][identifier.length] === '.')) {
				score = (i + 1) * 0x10000 + identifier.length;
				found = true;
				break;
			}
		}
		if (!found) return -1;
	}
	return score;
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? <Record<string, unknown>>value : {};
}
