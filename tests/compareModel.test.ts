import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });

import { UNCOMMITTED } from '../src/utils';
import { CompareEntry, CompareRefs, WORKING_TREE, buildCompareTree, changedRanges, compareEditorOptions, compareEntryFor, compareOptions, compareSideLabel, compareTreeToggles, describePendingSide, flattenCompareTree, linesAlike, matchesWords, packSyntaxStyle, parseNameStatus, parseNumStat, parseUnifiedDiff, queryWords, syntaxSegments, unpackSyntaxStyle, wholeFileDiff } from '../src/utils/compareModel';

const entry = (status: CompareEntry['status'], newPath: string, oldPath = newPath): CompareEntry => ({ status, oldPath, newPath, additions: 1, deletions: 0 });
const comparison = (entries: CompareEntry[], to: string | null = 'to', absentFolders: { left: string[], right: string[] } = { left: [], right: [] }) => ({ entries, to, absentFolders });

describe('compareEditorOptions', () => {
	const settings = (values: Partial<Record<'fontSize' | 'lineHeight' | 'letterSpacing' | 'tabSize' | 'stopRenderingLineAfter', unknown>>) => ({ fontSize: undefined, lineHeight: undefined, letterSpacing: undefined, tabSize: undefined, stopRenderingLineAfter: undefined, ...values });

	it('uses the editor\'s defaults, which differ on macOS', () => {
		expect(compareEditorOptions(settings({}), false)).toEqual({ fontSize: 14, lineHeight: 19, letterSpacing: 0, tabSize: 4, stopRenderingLineAfter: 10000 });
		expect(compareEditorOptions(settings({}), true)).toEqual({ fontSize: 12, lineHeight: 18, letterSpacing: 0, tabSize: 4, stopRenderingLineAfter: 10000 });
	});

	it('works out the line height from the font size, as a multiplier below 8, or as pixels', () => {
		expect(compareEditorOptions(settings({ fontSize: 16 }), false).lineHeight).toBe(22);
		expect(compareEditorOptions(settings({ fontSize: 16, lineHeight: 1.5 }), false).lineHeight).toBe(24);
		expect(compareEditorOptions(settings({ fontSize: 16, lineHeight: 30 }), false).lineHeight).toBe(30);
		expect(compareEditorOptions(settings({ lineHeight: 500 }), false).lineHeight).toBe(150);
	});

	it('reads numbers written as strings and keeps values in the editor\'s ranges', () => {
		expect(compareEditorOptions(settings({ fontSize: '18', letterSpacing: '0.5', tabSize: '2', stopRenderingLineAfter: '500' }), false)).toEqual({ fontSize: 18, lineHeight: 24, letterSpacing: 0.5, tabSize: 2, stopRenderingLineAfter: 500 });
		expect(compareEditorOptions(settings({ fontSize: 0, letterSpacing: 40, tabSize: 0, stopRenderingLineAfter: -5 }), false)).toEqual({ fontSize: 14, lineHeight: 19, letterSpacing: 20, tabSize: 1, stopRenderingLineAfter: -1 });
		expect(compareEditorOptions(settings({ fontSize: 2, tabSize: 'wide', stopRenderingLineAfter: 'all' }), false)).toEqual({ fontSize: 6, lineHeight: 8, letterSpacing: 0, tabSize: 4, stopRenderingLineAfter: 10000 });
	});
});

describe('parseNameStatus and parseNumStat', () => {
	it('reads renames, copies and type changes, and leaves binary counts empty', () => {
		expect(parseNameStatus(['M', 'a.ts', 'R087', 'old.ts', 'new.ts', 'C100', 'src.ts', 'copy.ts', 'T', 'link', ''].join('\0'))).toEqual([
			{ status: 'M', oldPath: 'a.ts', newPath: 'a.ts' },
			{ status: 'R', oldPath: 'old.ts', newPath: 'new.ts' },
			{ status: 'A', oldPath: 'copy.ts', newPath: 'copy.ts' },
			{ status: 'M', oldPath: 'link', newPath: 'link' }
		]);
		const counts = parseNumStat(['3\t1\ta.ts', '0\t0\t', 'old.ts', 'new.ts', '-\t-\timage.png', ''].join('\0'));
		expect(counts.get('a.ts')).toEqual({ additions: 3, deletions: 1 });
		expect(counts.get('new.ts')).toEqual({ additions: 0, deletions: 0 });
		expect(counts.get('image.png')).toEqual({ additions: null, deletions: null });
	});
});

describe('buildCompareTree and flattenCompareTree', () => {
	const entries = [entry('M', 'src/a.ts'), entry('R', 'src/new.ts', 'src/old.ts'), entry('D', 'gone.txt'), entry('A', 'lib/added.ts')];
	const left = ['src/a.ts', 'src/old.ts', 'gone.txt', 'docs/readme.md'];
	const right = ['src/a.ts', 'src/new.ts', 'lib/added.ts', 'docs/readme.md'];
	const tree = buildCompareTree(comparison(entries), { left, right });

	it('files each path once, with a gap on the side where it is missing', () => {
		const rows = flattenCompareTree(tree, { showAll: true, toggled: new Set(['docs/']), query: '' });
		expect(rows.map((row) => [row.path, row.leftName, row.rightName, row.entry?.status ?? null])).toEqual([
			['docs/', 'docs', 'docs', null],
			['docs/readme.md', 'readme.md', 'readme.md', null],
			['lib/', null, 'lib', null],
			['lib/added.ts', null, 'added.ts', 'A'],
			['src/', 'src', 'src', null],
			['src/a.ts', 'a.ts', 'a.ts', 'M'],
			['src/new.ts', 'old.ts', 'new.ts', 'R'],
			['gone.txt', 'gone.txt', null, 'D']
		]);
		expect(tree.changed).toBe(4);
		expect(tree.total).toBe(5);
	});

	it('shows only changes by default, and closes identical folders when showing all', () => {
		expect(flattenCompareTree(tree, { showAll: false, toggled: new Set(), query: '' }).map((row) => row.path)).toEqual(['lib/', 'lib/added.ts', 'src/', 'src/a.ts', 'src/new.ts', 'gone.txt']);
		const all = flattenCompareTree(tree, { showAll: true, toggled: new Set(), query: '' });
		expect(all.find((row) => row.path === 'docs/')).toMatchObject({ expanded: false, changed: 0, total: 1 });
		expect(all.some((row) => row.path === 'docs/readme.md')).toBe(false);
		expect(flattenCompareTree(tree, { showAll: false, toggled: new Set(['src/']), query: '' }).map((row) => row.path)).toEqual(['lib/', 'lib/added.ts', 'src/', 'gone.txt']);
	});

	it('filters by every word of the query, opening the folders it matches inside', () => {
		expect(flattenCompareTree(tree, { showAll: false, toggled: new Set(['src/']), query: 'SRC new' }).map((row) => row.path)).toEqual(['src/', 'src/new.ts']);
		expect(flattenCompareTree(tree, { showAll: false, toggled: new Set(), query: 'old' }).map((row) => row.path)).toEqual(['src/', 'src/new.ts']);
		expect(flattenCompareTree(tree, { showAll: false, toggled: new Set(), query: 'nothing' })).toEqual([]);
	});

	it('lists untracked files on the working tree side only', () => {
		const scratch: CompareEntry = { status: 'U', oldPath: 'scratch.txt', newPath: 'scratch.txt', additions: null, deletions: null };
		expect(buildCompareTree(comparison([scratch], null), { left: ['a.ts'], right: ['a.ts'] }).files.find((file) => file.path === 'scratch.txt')).toMatchObject({ leftName: null, rightName: 'scratch.txt' });
		expect(buildCompareTree(comparison([scratch]), null).files.find((file) => file.path === 'scratch.txt')).toMatchObject({ leftName: 'scratch.txt', rightName: null });
	});

	it('builds the changes alone until the full lists are asked for', () => {
		const changes = buildCompareTree(comparison(entries, 'to', { left: ['lib/'], right: [] }), null);
		expect(changes.total).toBe(4);
		expect(flattenCompareTree(changes, { showAll: true, toggled: new Set(), query: '' }).map((row) => row.path)).toEqual(['lib/', 'lib/added.ts', 'src/', 'src/a.ts', 'src/new.ts', 'gone.txt']);
		// Only a folder known to be absent leaves a gap; one holding nothing but additions may still exist on the left
		const added = buildCompareTree(comparison([entry('A', 'lib/added.ts'), entry('A', 'src/utils/new.ts')], 'to', { left: ['lib/'], right: [] }), null);
		expect(flattenCompareTree(added, { showAll: false, toggled: new Set(), query: '' }).filter((row) => row.kind === 'folder').map((row) => [row.path, row.leftName])).toEqual([['lib/', null], ['src/utils/', 'src/utils']]);
	});

	it('shares a row between a folder and the only folder inside it, when both are on the same sides', () => {
		const deep = buildCompareTree(comparison([entry('M', '.github/workflows/build.yml'), entry('A', 'web/compare/new/view.ts'), entry('M', 'web/main.ts')]), { left: ['.github/workflows/build.yml', '.github/CODEOWNERS', 'web/main.ts'], right: ['.github/workflows/build.yml', '.github/CODEOWNERS', 'web/main.ts', 'web/compare/new/view.ts'] });
		const rows = (showAll: boolean, toggled: string[] = []) => flattenCompareTree(deep, { showAll, toggled: new Set(toggled), query: '' }).map((row) => [row.path, row.leftName, row.rightName, row.depth]);
		expect(rows(false)).toEqual([
			['.github/workflows/', '.github/workflows', '.github/workflows', 0],
			['.github/workflows/build.yml', 'build.yml', 'build.yml', 1],
			['web/', 'web', 'web', 0],
			['web/compare/new/', null, 'compare/new', 1],
			['web/compare/new/view.ts', null, 'view.ts', 2],
			['web/main.ts', 'main.ts', 'main.ts', 1]
		]);
		// A file beside the inner folder keeps the two apart
		expect(rows(true).slice(0, 4).map((row) => row[0])).toEqual(['.github/', '.github/workflows/', '.github/workflows/build.yml', '.github/CODEOWNERS']);
		// The shared row opens and closes as the innermost folder
		expect(rows(false, ['.github/workflows/']).map((row) => row[0])).toEqual(['.github/workflows/', 'web/', 'web/compare/new/', 'web/compare/new/view.ts', 'web/main.ts']);
	});

	it('opens or closes every folder at once', () => {
		const deep = buildCompareTree(comparison([entry('M', '.github/workflows/build.yml'), entry('M', 'web/main.ts')]), { left: ['.github/workflows/build.yml', '.github/CODEOWNERS', 'web/main.ts', 'docs/a/b.md'], right: ['.github/workflows/build.yml', '.github/CODEOWNERS', 'web/main.ts', 'docs/a/b.md'] });
		const paths = (showAll: boolean, expanded: boolean) => flattenCompareTree(deep, { showAll, toggled: compareTreeToggles(deep, expanded), query: '' }).map((row) => row.path);
		expect(paths(true, true)).toEqual(['.github/', '.github/workflows/', '.github/workflows/build.yml', '.github/CODEOWNERS', 'docs/a/', 'docs/a/b.md', 'web/', 'web/main.ts']);
		expect(paths(true, false)).toEqual(['.github/', 'docs/a/', 'web/']);
		// The same toggles hold when a folder shares its row with the one inside it
		expect(paths(false, false)).toEqual(['.github/workflows/', 'web/']);
		expect(paths(false, true)).toEqual(['.github/workflows/', '.github/workflows/build.yml', 'web/', 'web/main.ts']);
	});

	it('shows where a file moved from when it changed folder', () => {
		const moved = buildCompareTree(comparison([entry('R', 'src/utils/helper.ts', 'lib/helper.ts')]), null);
		expect(flattenCompareTree(moved, { showAll: false, toggled: new Set(), query: '' }).pop()).toMatchObject({ leftName: 'lib/helper.ts', rightName: 'helper.ts' });
	});
});

describe('parseUnifiedDiff', () => {
	it('aligns removed and added lines, pads the shorter side and marks the changed characters', () => {
		const parsed = parseUnifiedDiff([
			'diff --git a/f b/f', 'index 1..2 100644', '--- a/f', '+++ b/f',
			'@@ -1,5 +1,5 @@', ' keep', '-const value = 1;', '-gone', '+const value = 2;', ' middle', '+added', ' end', '\\ No newline at end of file'
		].join('\n'));
		expect(parsed.rows.map((row) => [row.left?.no ?? null, row.left?.text ?? null, row.right?.no ?? null, row.right?.text ?? null, row.block])).toEqual([
			[1, 'keep', 1, 'keep', -1],
			[2, 'const value = 1;', 2, 'const value = 2;', 0],
			[3, 'gone', null, null, 0],
			[4, 'middle', 3, 'middle', -1],
			[null, null, 4, 'added', 1],
			[5, 'end', 5, 'end', -1]
		]);
		expect(parsed.rows[1].left!.range).toEqual([14, 15]);
		expect(parsed.blocks).toEqual([{ row: 1, kind: 'M' }, { row: 4, kind: 'A' }]);
		expect(parsed.leftLines).toBe(5);
		expect(parsed.rightLines).toBe(5);
	});

	it('reads whole-file diffs for added and removed files', () => {
		expect(parseUnifiedDiff(wholeFileDiff('a\nb\n', 'added')).rows.map((row) => [row.left, row.right?.text])).toEqual([[null, 'a'], [null, 'b']]);
		expect(parseUnifiedDiff(wholeFileDiff('a\n', 'removed')).blocks).toEqual([{ row: 0, kind: 'D' }]);
	});

	it('marks the differing middle only when paired lines are alike', () => {
		expect(linesAlike('\tbranches: [master, develop]', '\tbranches: [develop]')).toBe(true);
		expect(linesAlike('\t\t// CSS variables keep SVG colours live', '\t\tcolours: customColours.length > 0 ? customColours : defaults,')).toBe(false);
		expect(linesAlike('', '   ')).toBe(true);
		expect(linesAlike('\t\tchannel /= 255;', '\t\tif (!value.startsWith(\'color(srgb\')) channel /= 255;')).toBe(true);
		const parsed = parseUnifiedDiff(['@@ -1,2 +1,2 @@', '-\t// a comment about colours', '-\tconst value = 1;', '+\treturn themeColours;', '+\tconst value = 2;'].join('\n'));
		expect(parsed.rows.map((row) => [row.left!.range, row.right!.range])).toEqual([[null, null], [[15, 16], [15, 16]]]);
	});

	it('finds the differing middle of two lines', () => {
		expect(changedRanges('abcXdef', 'abcYYdef')).toEqual([[3, 4], [3, 5]]);
		expect(changedRanges('same', 'same')).toBeNull();
		expect(changedRanges('aa', 'aaa')).toEqual([[2, 2], [2, 3]]);
	});
});

describe('queryWords and matchesWords', () => {
	it('matches every word in any order, across fields, ignoring case', () => {
		const words = queryWords('  Feature  ABC ');
		expect(words).toEqual(['feature', 'abc']);
		expect(matchesWords(words, ['abc123', 'Add feature'])).toBe(true);
		expect(matchesWords(words, ['abc123', 'Fix bug'])).toBe(false);
		expect(matchesWords([], ['anything'])).toBe(true);
	});
});

describe('side labels', () => {
	it('names a side the same way before and after Git resolves it', () => {
		expect(WORKING_TREE).toBe(UNCOMMITTED);
		expect(compareSideLabel(WORKING_TREE, 'workingTree', null)).toBe('Working tree');
		expect(compareSideLabel('v1', 'tag', 'abcdef0123456789')).toBe('v1');
		expect(compareSideLabel('abcdef0', 'commit', 'abcdef0123456789')).toBe('abcdef01');
		const listed: CompareRefs = { headBranch: 'main', headHash: 'a'.repeat(40), refs: [{ kind: 'tag', name: 'v1', hash: 'b'.repeat(40), date: 1, subject: 'One' }], commits: [] };
		expect(describePendingSide('v1', listed)).toEqual({ label: 'v1', kind: 'tag' });
		expect(describePendingSide('HEAD', null)).toEqual({ label: 'HEAD', kind: 'head' });
		expect(describePendingSide(WORKING_TREE, null)).toEqual({ label: 'Working tree', kind: 'workingTree' });
		expect(describePendingSide('c'.repeat(40), listed)).toEqual({ label: 'cccccccc', kind: 'commit' });
		expect(describePendingSide('HEAD~3', listed)).toEqual({ label: 'HEAD~3', kind: 'commit' });
	});

	it('requests an identical file as an unchanged modification', () => {
		expect(compareEntryFor('a.ts', null)).toMatchObject({ status: 'M', oldPath: 'a.ts', newPath: 'a.ts' });
		const renamed = entry('R', 'b.ts', 'a.ts');
		expect(compareEntryFor('b.ts', renamed)).toBe(renamed);
	});
});

describe('compareOptions', () => {
	const refs: CompareRefs = {
		headBranch: 'develop', headHash: 'f00d' + '0'.repeat(36),
		refs: [
			{ kind: 'branch', name: 'main', hash: '1'.repeat(40), date: 50, subject: 'Merge branch \'develop\'' },
			{ kind: 'branch', name: 'develop', hash: 'f00d' + '0'.repeat(36), date: 40, subject: 'Latest work' },
			{ kind: 'branch', name: 'feature/dev-tools', hash: '2'.repeat(40), date: 60, subject: 'Tools' },
			{ kind: 'remote', name: 'origin/develop', hash: 'f00d' + '0'.repeat(36), date: 40, subject: 'Latest work' },
			{ kind: 'tag', name: 'v1.2.0', hash: '3'.repeat(40), date: 30, subject: 'Merge branch \'develop\'' },
			{ kind: 'tag', name: 'v1.10.0', hash: '4'.repeat(40), date: 35, subject: 'Release' },
			{ kind: 'tag', name: 'v1.1.0', hash: '5'.repeat(40), date: 20, subject: 'Release' }
		],
		commits: [
			{ hash: 'f00d' + '0'.repeat(36), date: 40, author: 'Ada', subject: 'Latest work' },
			{ hash: 'beef' + '0'.repeat(36), date: 39, author: 'Grace', subject: 'Fix develop build' }
		]
	};
	const names = (query: string, limit = 40) => compareOptions(refs, query, limit).options.map((option) => option.group + ':' + option.name);

	it('offers the working tree and HEAD, then each group with the current branch first and the rest newest first', () => {
		const list = compareOptions(refs, '', 40);
		expect(list.options.map((option) => option.group + ':' + option.name)).toEqual([
			'current:Working tree', 'current:HEAD',
			'branch:develop', 'branch:feature/dev-tools', 'branch:main',
			'remote:origin/develop',
			'tag:v1.10.0', 'tag:v1.2.0', 'tag:v1.1.0',
			'commit:Latest work', 'commit:Fix develop build'
		]);
		expect(list.options[1]).toMatchObject({ rev: 'HEAD', detail: 'Current branch: develop' });
		expect(list.best).toBe(0);
		expect(list.more).toEqual({});
	});

	it('matches branches and tags on their names, not on what their commit says', () => {
		expect(names('develop')).toEqual(['branch:develop', 'remote:origin/develop', 'commit:Fix develop build']);
		expect(names('merge')).toEqual(['other:merge']);
	});

	it('starts on the closest name: exact, then a name that begins with what was typed', () => {
		const exact = compareOptions(refs, 'develop', 40);
		expect(exact.options[exact.best].rev).toBe('develop');
		const prefix = compareOptions(refs, 'dev', 40);
		expect(prefix.options.map((option) => option.rev).slice(0, 2)).toEqual(['develop', 'feature/dev-tools']);
		expect(prefix.options[prefix.best].rev).toBe('develop');
		const head = compareOptions(refs, 'head', 40);
		expect(head.options[head.best].rev).toBe('HEAD');
		const tag = compareOptions(refs, 'v1.1', 40);
		expect(tag.options[tag.best].rev).toBe('v1.10.0');
		expect(names('tools feature')).toEqual(['branch:feature/dev-tools']);
	});

	it('finds commits by hash, subject or author, and refs by the hash they point at', () => {
		expect(names('grace')).toEqual(['commit:Fix develop build', 'other:grace']);
		expect(names('beef0')).toEqual(['commit:Fix develop build', 'other:beef0']);
		expect(names('f00d')).toEqual(['current:HEAD', 'branch:develop', 'remote:origin/develop', 'commit:Latest work', 'other:f00d']);
	});

	it('offers anything else typed as one word for Git to resolve', () => {
		const list = compareOptions(refs, 'HEAD~3', 40);
		expect(list.options).toEqual([expect.objectContaining({ group: 'other', rev: 'HEAD~3', kind: 'commit' })]);
		expect(list.best).toBe(0);
		expect(compareOptions(refs, 'no such thing', 40)).toEqual({ options: [], more: {}, best: -1 });
		expect(names('main')).toEqual(['branch:main']);
	});

	it('says how many more each group has than it lists', () => {
		const list = compareOptions(refs, '', 2);
		expect(list.options.filter((option) => option.group === 'tag').map((option) => option.name)).toEqual(['v1.10.0', 'v1.2.0']);
		expect(list.more).toEqual({ branch: 1, tag: 1 });
	});

	it('offers the working tree alone until the branches and tags arrive', () => {
		expect(compareOptions(null, '', 40)).toEqual({ options: [expect.objectContaining({ rev: WORKING_TREE })], more: {}, best: 0 });
	});
});

describe('syntaxSegments', () => {
	it('cuts a line at token starts and at the edges of the changed part', () => {
		const keyword = packSyntaxStyle(5, 0, 0), text = packSyntaxStyle(1, 0, 0);
		expect(syntaxSegments('let value = 1;', [0, keyword, 3, text], [4, 9]).map((s) => [s.start, s.end, s.style, s.changed])).toEqual([
			[0, 3, keyword, false],
			[3, 4, text, false],
			[4, 9, text, true],
			[9, 14, text, false]
		]);
	});

	it('leaves text plain without colours, and ignores an empty change', () => {
		expect(syntaxSegments('abc', null, [1, 1])).toEqual([{ start: 0, end: 3, style: -1, changed: false }]);
		expect(syntaxSegments('', [0, 1], null)).toEqual([]);
	});

	it('packs colour, font style and bracket level into one number', () => {
		expect(unpackSyntaxStyle(packSyntaxStyle(300, 3, 31))).toEqual({ colour: 300, fontStyle: 3, bracket: 31 });
	});
});
