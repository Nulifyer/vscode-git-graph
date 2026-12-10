import { SemanticContributions, SemanticTokenStyles, SemanticTokens, applySemanticTokens } from '../src/semanticTokenStyles';
import { SYNTAX_BOLD, SYNTAX_ITALIC, packSyntaxStyle, unpackSyntaxStyle } from '../src/utils/compareModel';

const scopeRules = [
	{ scope: 'entity.name.function', settings: { foreground: '#111111' } },
	{ scope: 'variable.other.readwrite', settings: { foreground: '#222222', fontStyle: 'italic' } },
	{ scope: ['keyword - keyword.operator', 'support.type'], settings: { foreground: '#333333' } },
	{ scope: 'source.ts variable.other.property', settings: { foreground: '#444444' } },
	{ scope: 'variable.other.property.ts', settings: { foreground: '#555555' } },
	{ scope: 'entity.name.function.member', settings: { foreground: '#666666' } },
	{ settings: { foreground: '#ffffff' } }
];
const noContributions: SemanticContributions = { superTypes: new Map(), scopes: [] };

function styles(rules: [string, unknown][] = [], contributions = noContributions) {
	return new SemanticTokenStyles({ rules, scopeRules }, contributions);
}

describe('SemanticTokenStyles', () => {
	it('prefers the rule that fits best: modifiers, then language, then a closer type, with later rules winning ties', () => {
		const theme = styles([['variable', '#000001'], ['variable.readonly', '#000002'], ['variable:ts', '#000003'], ['*.declaration', { bold: true }], ['variable', '#000004']]);
		expect(theme.style('variable', [], 'js')).toEqual({ foreground: '#000004', italic: true, bold: false, underline: false, strikethrough: false });
		expect(theme.style('variable', ['readonly'], 'ts')?.foreground).toBe('#000002');
		expect(theme.style('variable', [], 'ts')?.foreground).toBe('#000003');
		expect(theme.style('variable', ['declaration'], 'js')).toMatchObject({ foreground: '#000004', bold: true });
	});

	it('falls back to the TextMate scopes a token type stands for, for the properties rules leave unset', () => {
		const theme = styles([['variable', '#000001']]);
		// The scope's italic fills in, but its colour doesn't replace the rule's
		expect(theme.style('variable', [], 'js')).toEqual({ foreground: '#000001', italic: true, bold: false, underline: false, strikethrough: false });
		expect(theme.style('function', [], 'js')).toEqual({ foreground: '#111111' });
		// Selectors with exclusions and lists, and a descendant selector a lone scope can't match
		expect(theme.style('keyword', [], 'js')).toEqual({ foreground: '#333333' });
		expect(theme.style('type', ['defaultLibrary'], 'js')).toEqual({ foreground: '#333333' });
		expect(theme.style('property', [], 'js')).toBeNull();
		expect(theme.style('label', [], 'js')).toBeNull();
	});

	it('uses the scopes and super types extensions contribute', () => {
		const theme = styles([], { superTypes: new Map([['getter', 'property']]), scopes: [{ selector: 'property', language: 'typescript', scopes: ['variable.other.property.ts'] }] });
		expect(theme.style('property', [], 'typescript')).toEqual({ foreground: '#555555' });
		expect(theme.style('getter', [], 'typescript')).toEqual({ foreground: '#555555' });
		expect(theme.style('property', [], 'javascript')).toBeNull();
		// VS Code makes the old member type a kind of method
		expect(theme.style('member', [], 'js')).toEqual({ foreground: '#666666' });
	});

	it('reads font styles: a fontStyle string sets every property, and flags set only themselves', () => {
		const theme = styles([['class', { fontStyle: '' }], ['enum', { underline: true }], ['struct', { nothing: 1 }]]);
		expect(theme.style('class', [], 'js')).toEqual({ bold: false, italic: false, underline: false, strikethrough: false });
		expect(theme.style('enum', [], 'js')).toEqual({ underline: true });
		expect(theme.style('struct', [], 'js')).toBeNull();
	});
});

describe('applySemanticTokens', () => {
	const plain = packSyntaxStyle(1, 0, 0), keyword = packSyntaxStyle(2, SYNTAX_ITALIC, 0), bracket = packSyntaxStyle(3, 0, 1);
	const theme = styles([['variable', { foreground: '#00ff00', fontStyle: 'bold' }], ['function', '#0000ff']]);

	function apply(lines: string[], data: number[], documentLines = lines) {
		const file = lines.map(() => [0, plain, 3, keyword, 6, plain, 7, bracket, 8, plain]);
		const colours: (string | null)[] = [null, '#CCCCCC', '#AA0000', '#00AA00'];
		const tokens: SemanticTokens = { types: ['variable', 'function', 'unstyled'], modifiers: [], data, language: 'js', lines: documentLines };
		applySemanticTokens(file, lines, tokens, theme, colours);
		return { file, colours };
	}

	it('replaces the properties a token sets and keeps the rest, with bracket levels', () => {
		const { file, colours } = apply(['abcdefgh(ij)'], [0, 1, 4, 0, 0, 0, 5, 3, 1, 0]);
		expect(colours).toEqual([null, '#CCCCCC', '#AA0000', '#00AA00', '#00FF00', '#0000FF']);
		expect(file[0].map((value, index) => (index % 2 === 0 ? value : unpackSyntaxStyle(value)))).toEqual([
			0, { colour: 1, fontStyle: 0, bracket: 0 },
			1, { colour: 4, fontStyle: SYNTAX_BOLD, bracket: 0 },
			5, { colour: 2, fontStyle: SYNTAX_ITALIC, bracket: 0 },
			6, { colour: 5, fontStyle: 0, bracket: 0 },
			7, { colour: 5, fontStyle: 0, bracket: 1 },
			8, { colour: 5, fontStyle: 0, bracket: 0 },
			9, { colour: 1, fontStyle: 0, bracket: 0 }
		]);
	});

	it('skips unstyled tokens, lines the document no longer matches, and a carriage return the diff keeps', () => {
		const { file } = apply(['abcdefgh\r', 'abcdefgh', 'abcdefgh'], [0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 2, 0], ['abcdefgh', 'changed', 'abcdefgh']);
		expect(unpackSyntaxStyle(file[0][1]).colour).toBe(4);
		expect(file[1]).toEqual([0, plain, 3, keyword, 6, plain, 7, bracket, 8, plain]);
		expect(file[2]).toEqual([0, plain, 3, keyword, 6, plain, 7, bracket, 8, plain]);
	});
});
