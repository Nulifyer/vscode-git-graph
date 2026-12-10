import { buildPathIndex, isPathPattern, prefersPath, splitPath, suggestPaths } from '../src/utils/pathSuggestions';

const FILES = ['README.md', 'src/dataSource.ts', 'src/utils/historySearch.ts', 'web/findWidget.ts', 'web/styles/main.css'];

describe('buildPathIndex', () => {
	it('Should list each tracked file, each folder once, and the paths only in history', () => {
		// Run
		const index = buildPathIndex(FILES, ['src/gitGraphView.ts']);

		// Assert
		expect(index.entries).toStrictEqual([
			{ path: 'README.md', kind: 'file', historyOnly: false },
			{ path: 'src/dataSource.ts', kind: 'file', historyOnly: false },
			{ path: 'src/utils/historySearch.ts', kind: 'file', historyOnly: false },
			{ path: 'web/findWidget.ts', kind: 'file', historyOnly: false },
			{ path: 'web/styles/main.css', kind: 'file', historyOnly: false },
			{ path: 'src', kind: 'folder', historyOnly: false },
			{ path: 'src/utils', kind: 'folder', historyOnly: false },
			{ path: 'web', kind: 'folder', historyOnly: false },
			{ path: 'web/styles', kind: 'folder', historyOnly: false },
			{ path: 'src/gitGraphView.ts', kind: 'file', historyOnly: true }
		]);
	});
});

describe('suggestPaths', () => {
	const index = buildPathIndex(FILES, ['src/gitGraphView.ts']);

	it('Should rank the file whose name matches best first', () => {
		// Run
		const result = suggestPaths(index, 'datasou', 5);

		// Assert
		expect(result[0].entry.path).toBe('src/dataSource.ts');
		expect([...result[0].positions].sort((a, b) => a - b).map((i) => 'src/dataSource.ts'[i]).join('')).toBe('dataSou');
	});

	it('Should put a path typed in full first, so a folder comes before its files', () => {
		// Assert
		expect(suggestPaths(index, 'web/styles', 5)[0].entry).toStrictEqual({ path: 'web/styles', kind: 'folder', historyOnly: false });
		expect(suggestPaths(index, 'web/styles/', 5)[0].entry.path).toBe('web/styles');
	});

	it('Should put a folder typed in full first, even when more of its files match than are searched', () => {
		// Setup
		const files = Array.from({ length: 200 }, (_, i) => 't/t' + String(i).padStart(4, '0') + '.sh').concat(['contrib/t/.gitignore']);
		const big = buildPathIndex(files, []);

		// Assert
		expect(suggestPaths(big, 't/', 5)[0].entry).toStrictEqual({ path: 't', kind: 'folder', historyOnly: false });
		expect(suggestPaths(big, 'T', 5)[0].entry.path).toBe('t');
		expect(suggestPaths(big, 't/', 5)[0].positions).toStrictEqual(new Set([0]));
	});

	it('Should limit the suggestions', () => {
		// Run
		const result = suggestPaths(index, 's', 2);

		// Assert
		expect(result.filter((suggestion) => !suggestion.entry.historyOnly)).toHaveLength(2);
	});

	it('Should keep room for a path that is only in history', () => {
		// Run
		const result = suggestPaths(index, 'src', 2);

		// Assert
		expect(result.map((suggestion) => suggestion.entry.historyOnly)).toStrictEqual([false, false, true]);
	});

	it('Should suggest nothing for empty text or a pattern', () => {
		// Assert
		expect(suggestPaths(index, '  ', 5)).toStrictEqual([]);
		expect(suggestPaths(index, '*.css', 5)).toStrictEqual([]);
	});
});

describe('prefersPath', () => {
	const index = buildPathIndex(FILES, []);

	it('Should prefer a path for text with a slash, a wildcard or a file extension', () => {
		// Assert
		expect(prefersPath('src/data', index, false)).toBe(true);
		expect(prefersPath('*.css', index, true)).toBe(true);
		expect(prefersPath('main.css', index, true)).toBe(true);
	});

	it('Should prefer a path for text that starts a file name, unless a filter is set', () => {
		// Assert
		expect(prefersPath('findwid', index, false)).toBe(true);
		expect(prefersPath('findwid', index, true)).toBe(false);
	});

	it('Should prefer commits for other text', () => {
		// Assert
		expect(prefersPath('', index, false)).toBe(false);
		expect(prefersPath('fix', index, false)).toBe(false);
		expect(prefersPath('find widget', index, false)).toBe(false);
		expect(prefersPath('fi', index, false)).toBe(false);
		expect(prefersPath('findwid', null, false)).toBe(false);
	});
});

describe('isPathPattern', () => {
	it('Should detect wildcards', () => {
		// Assert
		expect(isPathPattern('*.css')).toBe(true);
		expect(isPathPattern('file?.ts')).toBe(true);
		expect(isPathPattern('src/file.ts')).toBe(false);
	});
});

describe('splitPath', () => {
	it('Should split a path into its folder and its name', () => {
		// Assert
		expect(splitPath('src/utils/historySearch.ts')).toStrictEqual({ dir: 'src/utils/', base: 'historySearch.ts' });
		expect(splitPath('README.md')).toStrictEqual({ dir: '', base: 'README.md' });
	});
});
