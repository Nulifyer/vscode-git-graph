/* Pure data shaping for the Compare view. Shared by the extension host and the Compare webview. */

/** The working tree as a side. The same value the graph view uses for its uncommitted changes row. */
export const WORKING_TREE = '*';

export type CompareFileStatus = 'A' | 'M' | 'D' | 'R' | 'U';
export type CompareMode = 'all' | 'since';
export type CompareRefKind = 'head' | 'branch' | 'remote' | 'tag' | 'commit' | 'workingTree';

export interface CompareEntry {
	readonly status: CompareFileStatus;
	readonly oldPath: string;
	readonly newPath: string;
	readonly additions: number | null;
	readonly deletions: number | null;
}

export interface CompareSideInfo {
	/** What the person picked: a branch, tag, commit hash, or WORKING_TREE. */
	readonly rev: string;
	/** The commit it resolved to, or NULL for the working tree. */
	readonly hash: string | null;
	readonly label: string;
	readonly kind: CompareRefKind;
	readonly subject: string | null;
}

export interface CompareResult {
	readonly left: CompareSideInfo;
	readonly right: CompareSideInfo;
	readonly mode: CompareMode;
	/** The commit the diff starts from: the left side, or the merge base in "since" mode. NULL when it is the working tree. */
	readonly from: string | null;
	/** The commit the diff ends at, or NULL for the working tree. */
	readonly to: string | null;
	/** The merge base of the two sides, or NULL when they share no history. */
	readonly base: string | null;
	/** TRUE when both modes give the same result, because the left side is the merge base. */
	readonly modesEqual: boolean;
	readonly entries: ReadonlyArray<CompareEntry>;
	/**
	 * Folders (with a trailing slash) that hold changes but don't exist on one side. Without the full file lists,
	 * a folder is taken to exist on both sides unless it is named here.
	 */
	readonly absentFolders: { readonly left: ReadonlyArray<string>, readonly right: ReadonlyArray<string> };
}

/** Every file on each side of a comparison. Only "All files" needs these, so they are read on request. */
export interface ComparePaths {
	readonly left: ReadonlyArray<string>;
	readonly right: ReadonlyArray<string>;
}

/** How a side is named wherever it is shown. */
export function compareSideLabel(rev: string, kind: CompareRefKind, hash: string | null) {
	if (kind === 'workingTree') return 'Working tree';
	return kind === 'commit' ? (hash ?? rev).substring(0, 8) : rev;
}

/** Describe a side before Git has resolved it, from what the ref list says about it. */
export function describePendingSide(rev: string, refs: CompareRefs | null): { readonly label: string, readonly kind: CompareRefKind } {
	let kind: CompareRefKind;
	if (rev === WORKING_TREE) kind = 'workingTree';
	else if (rev === 'HEAD') kind = 'head';
	else kind = refs?.refs.find((ref) => ref.name === rev)?.kind ?? 'commit';
	return { label: kind === 'commit' && !/^[0-9a-f]{40,64}$/.test(rev) ? rev : compareSideLabel(rev, kind, null), kind };
}

/** The file a tree row stands for, as a change. An identical file compares as an unchanged modification. */
export function compareEntryFor(path: string, entry: CompareEntry | null): CompareEntry {
	return entry ?? { status: 'M', oldPath: path, newPath: path, additions: 0, deletions: 0 };
}

export interface CompareRef {
	readonly kind: CompareRefKind;
	readonly name: string;
	readonly hash: string;
	readonly date: number;
	readonly subject: string;
}

export interface CompareCommit {
	readonly hash: string;
	readonly date: number;
	readonly author: string;
	readonly subject: string;
}

export interface CompareRefs {
	readonly headBranch: string | null;
	readonly headHash: string | null;
	readonly refs: ReadonlyArray<CompareRef>;
	readonly commits: ReadonlyArray<CompareCommit>;
}

export type CompareFileContent =
	{ readonly kind: 'diff', readonly diff: string } |
	/** Both sides have the same text, shown in full. */
	{ readonly kind: 'same', readonly diff: string, readonly reason: 'identical' | 'whitespace' | 'renamed' } |
	{ readonly kind: 'binary' } |
	{ readonly kind: 'tooLarge', readonly bytes: number } |
	{ readonly kind: 'modeOnly', readonly detail: string } |
	/** An untracked folder holding a repository of its own, whose files Git doesn't list. */
	{ readonly kind: 'folder' } |
	{ readonly kind: 'identical' };


/* Git output parsing */

/** Parse `git diff --name-status -z --find-renames` output. */
export function parseNameStatus(output: string) {
	const fields = output.split('\0'), records: { status: CompareFileStatus, oldPath: string, newPath: string }[] = [];
	let i = 0;
	while (i < fields.length && fields[i] !== '') {
		const status = fields[i][0];
		if (status === 'A' || status === 'M' || status === 'D' || status === 'T') {
			records.push({ status: status === 'T' ? 'M' : status, oldPath: fields[i + 1], newPath: fields[i + 1] });
			i += 2;
		} else if (status === 'R' || status === 'C') {
			records.push({ status: status === 'C' ? 'A' : 'R', oldPath: status === 'C' ? fields[i + 2] : fields[i + 1], newPath: fields[i + 2] });
			i += 3;
		} else {
			// Unmerged or unknown entries carry one path
			i += 2;
		}
	}
	return records;
}

/** Parse `git diff --numstat -z --find-renames` output, keyed by the new path. Binary files have NULL counts. */
export function parseNumStat(output: string) {
	const fields = output.split('\0'), counts = new Map<string, { additions: number | null, deletions: number | null }>();
	let i = 0;
	while (i < fields.length && fields[i] !== '') {
		const parts = fields[i].split('\t');
		if (parts.length !== 3) break;
		const value = { additions: parts[0] === '-' ? null : parseInt(parts[0]), deletions: parts[1] === '-' ? null : parseInt(parts[1]) };
		if (parts[2] !== '') {
			counts.set(parts[2], value);
			i += 1;
		} else {
			counts.set(fields[i + 2], value);
			i += 3;
		}
	}
	return counts;
}

/** Split NUL-terminated path lists, as printed by `git ls-tree -z` and `git ls-files -z`. */
export function parsePathList(output: string) {
	return output.split('\0').filter((path) => path !== '');
}


/* Folder tree */

export interface CompareTreeFolder {
	readonly kind: 'folder';
	readonly name: string;
	/** Path with a trailing slash. Empty for the root. */
	readonly path: string;
	readonly folders: Map<string, CompareTreeFolder>;
	readonly files: CompareTreeFile[];
	changed: number;
	total: number;
	inLeft: boolean;
	inRight: boolean;
}

export interface CompareTreeFile {
	readonly kind: 'file';
	readonly name: string;
	/** The path the row is filed under: the new path, or the old path for a deletion. */
	readonly path: string;
	readonly entry: CompareEntry | null;
	/** The name shown on the left, or NULL when the file does not exist there. */
	readonly leftName: string | null;
	readonly rightName: string | null;
}

/**
 * Build one tree containing every changed path, and every path on either side when the full lists are given. Each
 * change is filed under the path it has on the right (or on the left, for a deletion). A renamed file is one row
 * that shows its old name on the left.
 */
export function buildCompareTree(comparison: Pick<CompareResult, 'entries' | 'to' | 'absentFolders'>, paths: ComparePaths | null): CompareTreeFolder {
	const entries = comparison.entries, leftPaths = paths?.left ?? [], rightPaths = paths?.right ?? [];
	// Untracked files belong to the working tree, which is the left side unless the comparison ends at it
	const untrackedSide = comparison.to === null ? 'right' : 'left';
	const root = newFolder('', '');
	const byPath = new Map<string, CompareEntry>(), renamedFrom = new Set<string>();
	for (const entry of entries) {
		byPath.set(entry.status === 'D' ? entry.oldPath : entry.newPath, entry);
		if (entry.status === 'R') renamedFrom.add(entry.oldPath);
	}
	const left = new Set(leftPaths), right = new Set(rightPaths), all = new Set<string>();
	for (const path of leftPaths) if (!renamedFrom.has(path)) all.add(path);
	for (const path of rightPaths) all.add(path);
	for (const path of byPath.keys()) all.add(path);

	for (const path of all) {
		const entry = byPath.get(path) ?? null, parts = path.split('/');
		let folder = root;
		for (let i = 0; i < parts.length - 1; i++) {
			let child = folder.folders.get(parts[i]);
			if (!child) {
				child = newFolder(parts[i], parts.slice(0, i + 1).join('/') + '/');
				folder.folders.set(parts[i], child);
			}
			folder = child;
		}
		const name = parts[parts.length - 1];
		let inLeft: boolean, inRight: boolean;
		if (entry === null) {
			inLeft = left.has(path);
			inRight = right.has(path);
		} else if (entry.status === 'U') {
			// Untracked files are listed on the working tree's side only
			inLeft = untrackedSide === 'left';
			inRight = untrackedSide === 'right';
		} else {
			inLeft = entry.status !== 'A';
			inRight = entry.status !== 'D';
		}
		// A file renamed within its folder shows its old name; one moved from elsewhere shows where it came from
		const folderPath = path.substring(0, path.length - name.length);
		const leftName = inLeft ? (entry !== null && entry.status === 'R' ? (entry.oldPath.startsWith(folderPath) && !entry.oldPath.substring(folderPath.length).includes('/') ? entry.oldPath.substring(folderPath.length) : entry.oldPath) : name) : null;
		folder.files.push({ kind: 'file', name, path, entry, leftName, rightName: inRight ? name : null });
	}
	countFolder(root, paths !== null ? null : { left: new Set(comparison.absentFolders.left), right: new Set(comparison.absentFolders.right) });
	return root;
}

function newFolder(name: string, path: string): CompareTreeFolder {
	return { kind: 'folder', name, path, folders: new Map(), files: [], changed: 0, total: 0, inLeft: false, inRight: false };
}

/** Count a folder's files, and work out which sides it is on: from its files, or from the folders known to be absent. */
function countFolder(folder: CompareTreeFolder, absent: { left: ReadonlySet<string>, right: ReadonlySet<string> } | null) {
	folder.changed = 0;
	folder.total = folder.files.length;
	folder.inLeft = folder.files.some((file) => file.leftName !== null) || (absent !== null && !absent.left.has(folder.path));
	folder.inRight = folder.files.some((file) => file.rightName !== null) || (absent !== null && !absent.right.has(folder.path));
	for (const file of folder.files) if (file.entry !== null) folder.changed++;
	for (const child of folder.folders.values()) {
		countFolder(child, absent);
		folder.changed += child.changed;
		folder.total += child.total;
		folder.inLeft = folder.inLeft || child.inLeft;
		folder.inRight = folder.inRight || child.inRight;
	}
}

export interface CompareTreeRow {
	readonly kind: 'folder' | 'file';
	readonly depth: number;
	readonly path: string;
	readonly name: string;
	readonly leftName: string | null;
	readonly rightName: string | null;
	readonly entry: CompareEntry | null;
	readonly changed: number;
	readonly total: number;
	readonly expanded: boolean;
}

export interface CompareTreeView {
	/** Show identical files and folders too. */
	readonly showAll: boolean;
	/** Folders whose expansion the person changed from the default. */
	readonly toggled: ReadonlySet<string>;
	/** Words that must each appear in the path, in any order. */
	readonly query: string;
}

/**
 * Flatten the tree into the rows to show, folders first, each level sorted by name. A folder whose only visible
 * content is one folder, present on the same sides, shares its row: "a/b".
 */
export function flattenCompareTree(root: CompareTreeFolder, view: CompareTreeView): CompareTreeRow[] {
	const words = queryWords(view.query), rows: CompareTreeRow[] = [];
	const fileVisible = (file: CompareTreeFile) => (view.showAll || file.entry !== null) && matchesWords(words, [file.path, file.entry?.oldPath ?? '']);
	const folderVisible = (folder: CompareTreeFolder): boolean => folder.files.some(fileVisible) || [...folder.folders.values()].some(folderVisible);
	const walk = (folder: CompareTreeFolder, depth: number) => {
		for (let child of [...folder.folders.values()].sort((a, b) => compareNames(a.name, b.name))) {
			if (!folderVisible(child)) continue;
			let name = child.name;
			for (; ;) {
				const inner = [...child.folders.values()].filter(folderVisible);
				if (inner.length !== 1 || child.files.some(fileVisible) || inner[0].inLeft !== child.inLeft || inner[0].inRight !== child.inRight) break;
				child = inner[0];
				name += '/' + child.name;
			}
			// Folders with changes start open. Identical folders start closed. A search opens every folder it matches inside.
			const expanded = words.length > 0 || ((child.changed > 0) !== view.toggled.has(child.path));
			rows.push({ kind: 'folder', depth, path: child.path, name, leftName: child.inLeft ? name : null, rightName: child.inRight ? name : null, entry: null, changed: child.changed, total: child.total, expanded });
			if (expanded) walk(child, depth + 1);
		}
		for (const file of [...folder.files].sort((a, b) => compareNames(a.name, b.name))) {
			if (!fileVisible(file)) continue;
			rows.push({ kind: 'file', depth, path: file.path, name: file.name, leftName: file.leftName, rightName: file.rightName, entry: file.entry, changed: file.entry !== null ? 1 : 0, total: 1, expanded: false });
		}
	};
	walk(root, 0);
	return rows;
}

/**
 * The toggles that open every folder, or close every folder. Folders with changes start open and identical folders
 * start closed, so each is toggled from that default where needed.
 */
export function compareTreeToggles(root: CompareTreeFolder, expanded: boolean) {
	const toggled = new Set<string>();
	const walk = (folder: CompareTreeFolder) => {
		for (const child of folder.folders.values()) {
			if ((child.changed > 0) !== expanded) toggled.add(child.path);
			walk(child);
		}
	};
	walk(root);
	return toggled;
}

function compareNames(a: string, b: string) {
	return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}


/* Search */

export function queryWords(query: string) {
	return query.toLowerCase().split(/\s+/).filter((word) => word !== '');
}

/** TRUE when each word appears in at least one of the fields. */
export function matchesWords(words: ReadonlyArray<string>, fields: ReadonlyArray<string>) {
	if (words.length === 0) return true;
	const haystack = fields.map((field) => field.toLowerCase());
	return words.every((word) => haystack.some((field) => field.includes(word)));
}


/* Choosing a side */

export type CompareOptionGroup = 'current' | 'branch' | 'remote' | 'tag' | 'commit' | 'other';

export interface CompareOption {
	readonly rev: string;
	readonly kind: CompareRefKind;
	readonly group: CompareOptionGroup;
	readonly name: string;
	/** A commit subject, an author, or a description of the option. */
	readonly detail: string;
	readonly date: number | null;
	readonly hash: string | null;
}

export interface CompareOptions {
	readonly options: CompareOption[];
	/** How many more matches each group has than it lists. */
	readonly more: { readonly [group in CompareOptionGroup]?: number };
	/** The option to offer first: the closest match to what was typed, or the first option. -1 when there are none. */
	readonly best: number;
}

/** How well a name matches the typed words. Lower is closer; -1 is no match. */
function nameRank(name: string, typed: string, words: ReadonlyArray<string>) {
	const lower = name.toLowerCase();
	if (lower === typed) return 0;
	if (lower.startsWith(typed)) return 1;
	const last = lower.substring(lower.lastIndexOf('/') + 1);
	if (last.startsWith(typed)) return 2;
	return words.every((word) => lower.includes(word)) ? 3 : -1;
}

/**
 * The sides to offer for what was typed: the working tree and HEAD, then branches, remote branches, tags and recent
 * commits. Branches and tags match on their name or commit hash, closest name first, then newest first; commits
 * match on their hash, subject or author. Anything else typed as one word is offered as a revision for Git to resolve.
 */
export function compareOptions(refs: CompareRefs | null, query: string, groupLimit: number): CompareOptions {
	const words = queryWords(query), typed = query.trim().toLowerCase();
	const ranked: { option: CompareOption, rank: number }[] = [], more: { [group in CompareOptionGroup]?: number } = {};
	const rankOf = (name: string, hash: string | null) => {
		if (words.length === 0) return 3;
		const rank = nameRank(name, typed, words);
		return rank === -1 && hash !== null && words.length === 1 && typed.length >= 4 && hash.startsWith(typed) ? 3 : rank;
	};

	const workingTree = rankOf('Working tree', null);
	if (workingTree !== -1) ranked.push({ option: { rev: WORKING_TREE, kind: 'workingTree', group: 'current', name: 'Working tree', detail: 'Your files on disk, including uncommitted changes', date: null, hash: null }, rank: workingTree });
	if (refs === null) return { options: ranked.map((item) => item.option), more, best: ranked.length > 0 ? 0 : -1 };
	if (refs.headHash !== null) {
		const head = rankOf('HEAD', refs.headHash);
		if (head !== -1) ranked.push({ option: { rev: 'HEAD', kind: 'head', group: 'current', name: 'HEAD', detail: refs.headBranch !== null ? 'Current branch: ' + refs.headBranch : 'Detached', date: null, hash: refs.headHash }, rank: head });
	}
	for (const group of ['branch', 'remote', 'tag'] as const) {
		const matches: { option: CompareOption, rank: number }[] = [];
		for (const ref of refs.refs) {
			if (ref.kind !== group) continue;
			const rank = rankOf(ref.name, ref.hash);
			if (rank !== -1) matches.push({ option: { rev: ref.name, kind: ref.kind, group, name: ref.name, detail: ref.subject, date: ref.date, hash: ref.hash }, rank });
		}
		matches.sort((a, b) => a.rank - b.rank || (b.option.name === refs.headBranch ? 1 : 0) - (a.option.name === refs.headBranch ? 1 : 0) || b.option.date! - a.option.date! || compareNames(a.option.name, b.option.name));
		if (matches.length > groupLimit) more[group] = matches.length - groupLimit;
		ranked.push(...matches.slice(0, groupLimit));
	}
	let commits = 0;
	for (const commit of refs.commits) {
		if (!matchesWords(words, [commit.hash, commit.subject, commit.author])) continue;
		if (++commits > groupLimit) continue;
		ranked.push({ option: { rev: commit.hash, kind: 'commit', group: 'commit', name: commit.subject || commit.hash.substring(0, 8), detail: commit.author, date: commit.date, hash: commit.hash }, rank: 4 });
	}
	if (commits > groupLimit) more.commit = commits - groupLimit;
	const revision = query.trim();
	if (revision !== '' && !/\s/.test(revision) && !ranked.some((item) => item.option.rev === revision || item.option.name === revision)) {
		ranked.push({ option: { rev: revision, kind: 'commit', group: 'other', name: revision, detail: 'Any commit hash, branch, tag or revision Git understands', date: null, hash: null }, rank: 5 });
	}
	let best = ranked.length > 0 ? 0 : -1;
	ranked.forEach((item, index) => {
		if (item.rank < ranked[best].rank) best = index;
	});
	return { options: ranked.map((item) => item.option), more, best };
}


/* File diff */

export interface CompareLine {
	readonly no: number;
	readonly text: string;
	/** Changed character range [start, end), when the line pairs with a line on the other side. */
	readonly range: readonly [number, number] | null;
}

export interface CompareRow {
	readonly left: CompareLine | null;
	readonly right: CompareLine | null;
	/** Index of the change block this row belongs to, or -1 for an unchanged row. */
	readonly block: number;
}

export interface CompareBlock {
	/** The first row of the block. */
	readonly row: number;
	readonly kind: 'M' | 'A' | 'D';
}

export interface ParsedCompareDiff {
	readonly rows: CompareRow[];
	readonly blocks: CompareBlock[];
	readonly leftLines: number;
	readonly rightLines: number;
}

/**
 * Turn a unified diff of one file into aligned side-by-side rows. Removed and added lines in the same block pair up
 * in order; the shorter side gets empty rows. Paired lines mark the part that differs.
 */
export function parseUnifiedDiff(diff: string): ParsedCompareDiff {
	const rows: CompareRow[] = [], blocks: CompareBlock[] = [];
	let leftNo = 0, rightNo = 0, inHunk = false, removed: string[] = [], added: string[] = [];
	const flush = () => {
		if (removed.length === 0 && added.length === 0) return;
		const block = blocks.length;
		blocks.push({ row: rows.length, kind: removed.length > 0 && added.length > 0 ? 'M' : added.length > 0 ? 'A' : 'D' });
		for (let i = 0; i < Math.max(removed.length, added.length); i++) {
			const l = i < removed.length ? removed[i] : null, r = i < added.length ? added[i] : null;
			const ranges = l !== null && r !== null && linesAlike(l, r) ? changedRanges(l, r) : null;
			rows.push({
				left: l !== null ? { no: ++leftNo, text: l, range: ranges ? ranges[0] : null } : null,
				right: r !== null ? { no: ++rightNo, text: r, range: ranges ? ranges[1] : null } : null,
				block
			});
		}
		removed = [];
		added = [];
	};
	for (const line of diff.split('\n')) {
		const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (header !== null) {
			flush();
			leftNo = parseInt(header[1]) - 1;
			rightNo = parseInt(header[2]) - 1;
			// A zero start means the side is empty
			if (leftNo < 0) leftNo = 0;
			if (rightNo < 0) rightNo = 0;
			inHunk = true;
			continue;
		}
		if (!inHunk) continue;
		const marker = line[0], text = line.endsWith('\r') ? line.slice(1, -1) : line.slice(1);
		if (marker === '-') {
			if (added.length > 0) flush();
			removed.push(text);
		} else if (marker === '+') {
			added.push(text);
		} else if (marker === ' ') {
			flush();
			rows.push({ left: { no: ++leftNo, text, range: null }, right: { no: ++rightNo, text, range: null }, block: -1 });
		} else if (marker === '\\') {
			// "\ No newline at end of file"
		} else if (line.startsWith('diff --git')) {
			flush();
			inHunk = false;
		}
	}
	flush();
	return { rows, blocks, leftLines: leftNo, rightLines: rightNo };
}

/** The differing middle of two lines, after their common start and end. */
export function changedRanges(a: string, b: string): [[number, number], [number, number]] | null {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let end = 0;
	while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	if (start === a.length && start === b.length) return null;
	return [[start, a.length - end], [start, b.length - end]];
}

/**
 * TRUE when two paired lines share enough text for the differing middle to be worth marking. Lines that merely sit
 * opposite each other, sharing little but indentation, are shown as wholly changed.
 */
export function linesAlike(a: string, b: string) {
	const x = a.trim(), y = b.trim();
	if (x === '' || y === '') return x === y;
	let start = 0;
	while (start < x.length && start < y.length && x[start] === y[start]) start++;
	let end = 0;
	while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
	// Alike when a third of the longer line is shared, or most of the shorter one is: text added to an otherwise unchanged line
	return (start + end) * 3 >= Math.max(x.length, y.length) || (start + end) * 3 >= Math.min(x.length, y.length) * 2;
}

/** Build a diff showing a whole file as added, removed, or the same on both sides. */
export function wholeFileDiff(text: string, side: 'added' | 'removed' | 'same') {
	const lines = text.split('\n');
	if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
	const marker = side === 'added' ? '+' : side === 'removed' ? '-' : ' ';
	const header = side === 'added' ? '@@ -0,0 +1,' + lines.length + ' @@' : side === 'removed' ? '@@ -1,' + lines.length + ' +0,0 @@' : '@@ -1,' + lines.length + ' +1,' + lines.length + ' @@';
	return header + '\n' + lines.map((line) => marker + line).join('\n') + '\n';
}


/* Editor appearance */

/** How the editor sets out code. The Compare view's text follows it, so code looks as it does in the editor. */
export interface CompareEditorOptions {
	/** In pixels, as are the line height and letter spacing. */
	readonly fontSize: number;
	readonly lineHeight: number;
	readonly letterSpacing: number;
	/** The columns a tab advances to the next multiple of. */
	readonly tabSize: number;
	/** The characters of a line drawn before the rest is left out, or -1 to draw every line whole. */
	readonly stopRenderingLineAfter: number;
}

/**
 * The `editor.fontSize`, `editor.lineHeight`, `editor.letterSpacing`, `editor.tabSize` and
 * `editor.stopRenderingLineAfter` settings for a file's language, as read. The view works them out, as it runs where
 * VS Code's window does, which decides the defaults.
 */
export interface CompareEditorSettings {
	readonly fontSize: unknown;
	readonly lineHeight: unknown;
	readonly letterSpacing: unknown;
	readonly tabSize: unknown;
	readonly stopRenderingLineAfter: unknown;
}

/**
 * Work out the editor's font size, line height, letter spacing and tab size from its settings, as VS Code does. A line
 * height of 0 follows the font size, and one below 8 multiplies it.
 * @param mac Whether VS Code runs on macOS, where the default font size and line height ratio differ.
 */
export function compareEditorOptions(settings: CompareEditorSettings, mac: boolean): CompareEditorOptions {
	const defaultFontSize = mac ? 12 : 14;
	let fontSize = settingNumber(settings.fontSize, defaultFontSize);
	fontSize = fontSize === 0 ? defaultFontSize : clamp(fontSize, 6, 100);
	let lineHeight = clamp(settingNumber(settings.lineHeight, 0), 0, 150);
	if (lineHeight === 0) lineHeight = (mac ? 1.5 : 1.35) * fontSize;
	else if (lineHeight < 8) lineHeight *= fontSize;
	const tabSize = parseInt(String(settings.tabSize ?? 4), 10), stopAfter = parseInt(String(settings.stopRenderingLineAfter ?? 10000), 10);
	return {
		fontSize,
		lineHeight: Math.max(8, Math.round(lineHeight)),
		letterSpacing: clamp(settingNumber(settings.letterSpacing, 0), -5, 20),
		tabSize: isNaN(tabSize) ? 4 : Math.max(1, tabSize),
		stopRenderingLineAfter: isNaN(stopAfter) ? 10000 : clamp(stopAfter, -1, 1073741824)
	};
}

/** A number setting, which may have been written as a string, or the default when it isn't one. */
function settingNumber(value: unknown, fallback: number) {
	const parsed = typeof value === 'number' ? value : typeof value === 'string' ? parseFloat(value) : NaN;
	return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}


/* Syntax colours */

/**
 * Syntax colours for both sides of a file, as the VS Code editor colours them. Each line is a flat list of
 * [start column, style] pairs; a pair's style runs until the next pair's start. A side is null when no grammar
 * applies to its file.
 */
export interface CompareSyntax {
	/** The theme's token colours, by the colour index a style holds. Index 1 is the editor's default text colour. */
	readonly colours: ReadonlyArray<string | null>;
	readonly left: ReadonlyArray<ReadonlyArray<number>> | null;
	readonly right: ReadonlyArray<ReadonlyArray<number>> | null;
}

/** A style packs the colour index in its low 9 bits, then the font style, then the bracket level. */
export const SYNTAX_FONT_SHIFT = 9;
export const SYNTAX_BRACKET_SHIFT = 13;
/** Font style bits, as TextMate themes give them. */
export const SYNTAX_ITALIC = 1, SYNTAX_BOLD = 2, SYNTAX_UNDERLINE = 4, SYNTAX_STRIKETHROUGH = 8;
/** Bracket nesting levels repeat after this many, as the editor's do. */
export const SYNTAX_BRACKET_LEVELS = 30;
/** The bracket field of a closing bracket that closes nothing. Levels are stored one higher, so 0 means no bracket. */
export const SYNTAX_UNEXPECTED_BRACKET = 31;

export function packSyntaxStyle(colour: number, fontStyle: number, bracket: number) {
	return colour | fontStyle << SYNTAX_FONT_SHIFT | bracket << SYNTAX_BRACKET_SHIFT;
}

export function unpackSyntaxStyle(style: number) {
	return { colour: style & 0x1ff, fontStyle: style >>> SYNTAX_FONT_SHIFT & 0xf, bracket: style >>> SYNTAX_BRACKET_SHIFT & 0x1f };
}

export interface SyntaxSegment {
	readonly start: number;
	readonly end: number;
	/** The style of this run, or -1 for plain text. */
	readonly style: number;
	/** Whether the run is inside the part of the line that differs from the other side. */
	readonly changed: boolean;
}

/**
 * Split a line into runs that share one style and are wholly inside or outside the changed part, so both can be
 * drawn at once.
 */
export function syntaxSegments(text: string, tokens: ReadonlyArray<number> | null, range: readonly [number, number] | null): SyntaxSegment[] {
	const cuts = new Set<number>([0, text.length]);
	const changed = range !== null && range[0] < range[1] ? range : null;
	if (changed !== null) {
		cuts.add(Math.min(changed[0], text.length));
		cuts.add(Math.min(changed[1], text.length));
	}
	if (tokens !== null) {
		for (let i = 0; i < tokens.length; i += 2) {
			if (tokens[i] > 0 && tokens[i] < text.length) cuts.add(tokens[i]);
		}
	}
	const points = [...cuts].sort((a, b) => a - b), segments: SyntaxSegment[] = [];
	let token = 0;
	for (let i = 0; i + 1 < points.length; i++) {
		const start = points[i], end = points[i + 1];
		if (start === end) continue;
		let style = -1;
		if (tokens !== null) {
			while (token + 2 < tokens.length && tokens[token + 2] <= start) token += 2;
			if (token < tokens.length && tokens[token] <= start) style = tokens[token + 1];
		}
		segments.push({ start, end, style, changed: changed !== null && start >= changed[0] && end <= changed[1] });
	}
	return segments;
}


/* Messages between the Compare view and the extension host */

export interface CompareInitialState {
	readonly repo: string;
	readonly repoName: string;
	readonly left: string;
	readonly right: string;
	readonly mode: CompareMode;
	/** The side whose picker opens first, when the view was opened to choose one. */
	readonly pick: 'left' | 'right' | null;
}

export type CompareRequest =
	{ readonly command: 'refs', readonly requestId: number } |
	{ readonly command: 'compare', readonly requestId: number, readonly left: string, readonly right: string, readonly mode: CompareMode } |
	{ readonly command: 'paths', readonly requestId: number, readonly from: string | null, readonly to: string | null } |
	{ readonly command: 'file', readonly requestId: number, readonly from: string | null, readonly to: string | null, readonly oldPath: string, readonly newPath: string, readonly status: CompareFileStatus, readonly ignoreWhitespace: boolean } |
	{ readonly command: 'openDiff', readonly from: string | null, readonly to: string | null, readonly oldPath: string, readonly newPath: string, readonly status: CompareFileStatus };

export type CompareResponse =
	{ readonly command: 'refs', readonly requestId: number, readonly refs: CompareRefs | null, readonly error: string | null } |
	{ readonly command: 'compare', readonly requestId: number, readonly result: CompareResult | null, readonly error: string | null } |
	{ readonly command: 'paths', readonly requestId: number, readonly paths: ComparePaths | null, readonly error: string | null } |
	{ readonly command: 'file', readonly requestId: number, readonly content: CompareFileContent | null, readonly editor: CompareEditorSettings | null, readonly error: string | null } |
	/**
	 * Syntax colours for the file of the same request, sent after its text. With a side, only that side's colours
	 * changed: the other side is null, and keeps the colours it has.
	 */
	{ readonly command: 'syntax', readonly requestId: number, readonly syntax: CompareSyntax | null, readonly side: 'left' | 'right' | null } |
	{ readonly command: 'error', readonly error: string } |
	/** The view was asked to show two other sides. */
	{ readonly command: 'set', readonly left: string, readonly right: string, readonly pick: 'left' | 'right' | null } |
	/** Files in the working tree changed. */
	{ readonly command: 'refresh' } |
	/** The colour theme, a syntax setting or the installed grammars changed, so the file's colours are out of date. */
	{ readonly command: 'restyle' };
