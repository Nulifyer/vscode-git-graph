import * as fs from 'fs';
import * as path from 'path';
import { CompareCommit, CompareEntry, CompareFileContent, CompareFileStatus, CompareMode, ComparePaths, CompareRef, CompareRefKind, CompareRefs, CompareResult, CompareSideInfo, WORKING_TREE, compareSideLabel, parseNameStatus, parseNumStat, parsePathList, wholeFileDiff } from './utils/compareModel';

export type CompareGitExec = (repo: string, args: string[]) => Promise<string>;
export type CompareReadFile = (file: string) => Promise<Buffer>;
export type CompareIsFolder = (folder: string) => Promise<boolean>;

/** Show a whole file in one diff; Git clamps the context to the file's length. */
const FULL_CONTEXT = '--unified=2147483647';
/** Larger diffs are opened in the VS Code diff editor instead. */
export const MAX_DIFF_BYTES = 8 * 1024 * 1024;
const RECENT_COMMITS = 300;
/** Beyond this many folders that might be missing on a side, they are all taken to exist rather than checked. */
const MAX_FOLDER_CHECKS = 400;
const FIELD = '\x1f';

/**
 * Reads what the Compare view needs from Git. Each side is a branch, tag, commit or the working tree.
 */
export class CompareData {
	constructor(
		private readonly git: CompareGitExec,
		private readonly readFile: CompareReadFile = (file) => fs.promises.readFile(file),
		private readonly isFolder: CompareIsFolder = (folder) => fs.promises.stat(folder).then((stats) => stats.isDirectory(), () => false)
	) { }

	/** Branches, tags and recent commits to choose a side from. */
	public async getRefs(repo: string): Promise<CompareRefs> {
		const [refOutput, logOutput, headBranch, headHash] = await Promise.all([
			this.git(repo, ['for-each-ref', '--format=%(refname)' + FIELD + '%(objectname)' + FIELD + '%(*objectname)' + FIELD + '%(creatordate:unix)' + FIELD + '%(subject)', 'refs/heads', 'refs/remotes', 'refs/tags']),
			this.git(repo, ['-c', 'log.showSignature=false', 'log', '--branches', '--tags', '--remotes', 'HEAD', '--date-order', '--max-count=' + RECENT_COMMITS, '--format=%H' + FIELD + '%ct' + FIELD + '%an' + FIELD + '%s']).catch(() => ''),
			this.git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']).then((output) => output.trim() || null, () => null),
			this.git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD']).then((output) => output.trim() || null, () => null)
		]);
		const refs: CompareRef[] = [];
		for (const line of refOutput.split('\n')) {
			const [refName, objectName, peeled, date, subject] = line.split(FIELD);
			if (!refName) continue;
			let kind: CompareRefKind, name: string;
			if (refName.startsWith('refs/heads/')) {
				kind = 'branch';
				name = refName.substring(11);
			} else if (refName.startsWith('refs/remotes/')) {
				if (refName.endsWith('/HEAD')) continue;
				kind = 'remote';
				name = refName.substring(13);
			} else {
				kind = 'tag';
				name = refName.substring(10);
			}
			refs.push({ kind, name, hash: peeled || objectName, date: parseInt(date) || 0, subject: subject ?? '' });
		}
		const commits: CompareCommit[] = [];
		for (const line of logOutput.split('\n')) {
			const [hash, date, author, ...subject] = line.split(FIELD);
			if (!hash || !date) continue;
			commits.push({ hash, date: parseInt(date), author, subject: subject.join(FIELD) });
		}
		return { headBranch, headHash, refs, commits };
	}

	/** Resolve what the person picked to a commit. The working tree stays unresolved. */
	public async resolve(repo: string, rev: string): Promise<CompareSideInfo> {
		if (rev === WORKING_TREE) return { rev, hash: null, label: compareSideLabel(rev, 'workingTree', null), kind: 'workingTree', subject: null };
		if (rev === '' || rev.startsWith('-')) throw new Error('“' + rev + '” isn\'t a branch, tag or commit in this repository.');
		let hash: string;
		try {
			hash = (await this.git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', rev + '^{commit}'])).trim();
		} catch (_) {
			hash = '';
		}
		if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new Error('“' + rev + '” isn\'t a branch, tag or commit in this repository.');
		const [kind, subject] = await Promise.all([this.kindOf(repo, rev, hash), this.git(repo, ['-c', 'log.showSignature=false', 'log', '-1', '--format=%s', hash]).then((output) => output.trim(), () => null)]);
		return { rev, hash, label: compareSideLabel(rev, kind, hash), kind, subject };
	}

	private async kindOf(repo: string, rev: string, hash: string): Promise<CompareRefKind> {
		if (rev === 'HEAD') return 'head';
		if (hash.startsWith(rev.toLowerCase())) return 'commit';
		const full = await this.git(repo, ['rev-parse', '--symbolic-full-name', rev]).then((output) => output.trim().split('\n').pop() ?? '', () => '');
		if (full.startsWith('refs/heads/')) return 'branch';
		if (full.startsWith('refs/remotes/')) return 'remote';
		if (full.startsWith('refs/tags/')) return 'tag';
		return 'commit';
	}

	/**
	 * Compare two sides. In "since" mode the diff starts at the merge base, so it shows only what the right side
	 * changed after the two diverged.
	 */
	public async compare(repo: string, leftRev: string, rightRev: string, mode: CompareMode, showUntracked: boolean): Promise<CompareResult> {
		const [left, right] = await Promise.all([this.resolve(repo, leftRev), this.resolve(repo, rightRev)]);
		const baseFor = async (a: string | null, b: string | null) => {
			if (a === b) return a;
			const [x, y] = [a ?? await this.headHash(repo), b ?? await this.headHash(repo)];
			if (x === null || y === null) return null;
			return this.git(repo, ['merge-base', x, y]).then((output) => output.trim() || null, () => null);
		};
		const base = await baseFor(left.hash, right.hash);
		const modesEqual = base === null || base === left.hash || (left.hash === null && base === await this.headHash(repo));
		const from = mode === 'since' && base !== null && !modesEqual ? base : left.hash;
		const to = right.hash;
		const sides = diffSides(from, to);

		const [nameStatus, numStat, untracked] = await Promise.all([
			sides === null ? Promise.resolve('') : this.git(repo, ['-c', 'core.quotePath=false', 'diff', '--name-status', '--find-renames', '-z', ...sides]),
			sides === null ? Promise.resolve('') : this.git(repo, ['-c', 'core.quotePath=false', 'diff', '--numstat', '--find-renames', '-z', ...sides]),
			sides !== null && (from === null || to === null) && showUntracked ? this.git(repo, ['ls-files', '-z', '--others', '--exclude-standard']).then(parsePathList) : Promise.resolve([])
		]);
		const counts = parseNumStat(numStat);
		const entries: CompareEntry[] = parseNameStatus(nameStatus).map((record) => ({ ...record, additions: counts.get(record.newPath)?.additions ?? null, deletions: counts.get(record.newPath)?.deletions ?? null }));
		for (let file of untracked) {
			// A repository nested in this one is listed as a single path with a trailing slash
			if (file.endsWith('/')) file = file.slice(0, -1);
			entries.push({ status: 'U', oldPath: file, newPath: file, additions: null, deletions: null });
		}

		// A folder may be missing on the side where every change in it is an added or a removed file
		const maybeAbsent = { left: new Set<string>(), right: new Set<string>() };
		for (const entry of entries) {
			const side = entry.status === 'D' ? 'right' : entry.status === 'U' ? (to === null ? 'left' : 'right') : entry.status === 'M' ? null : 'left';
			if (side === null) continue;
			const filed = entry.status === 'D' ? entry.oldPath : entry.newPath;
			for (let slash = filed.indexOf('/'); slash !== -1; slash = filed.indexOf('/', slash + 1)) maybeAbsent[side].add(filed.substring(0, slash + 1));
		}
		const [absentLeft, absentRight] = await Promise.all([this.absentFolders(repo, from, [...maybeAbsent.left]), this.absentFolders(repo, to, [...maybeAbsent.right])]);
		return { left, right, mode: modesEqual ? 'all' : mode, from, to, base, modesEqual, entries, absentFolders: { left: absentLeft, right: absentRight } };
	}

	/** Which of these folders (each with a trailing slash) don't exist on one side: a commit, or the working tree when NULL. */
	private async absentFolders(repo: string, hash: string | null, folders: string[]) {
		if (folders.length === 0 || folders.length > MAX_FOLDER_CHECKS) return [];
		if (hash === null) {
			const found = await Promise.all(folders.map((folder) => this.isFolder(path.join(repo, folder))));
			return folders.filter((_, index) => !found[index]);
		}
		// -r and -t list every folder that exists on the way to, and inside, the ones asked about
		const present = new Set(parsePathList(await this.git(repo, ['ls-tree', '-d', '-r', '-t', '-z', '--name-only', hash, '--', ...folders.map((folder) => folder.slice(0, -1))])));
		return folders.filter((folder) => !present.has(folder.slice(0, -1)));
	}

	/** Every file on each side of a comparison, given the commits it runs between. Untracked files are not listed. */
	public async paths(repo: string, from: string | null, to: string | null): Promise<ComparePaths> {
		const [left, right] = await Promise.all([this.sidePaths(repo, from), from === to ? null : this.sidePaths(repo, to)]);
		return { left, right: right ?? left };
	}

	private headHash(repo: string) {
		return this.git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD']).then((output) => output.trim() || null, () => null);
	}

	/** Every file on one side: the commit's tree, or the tracked files in the working tree. */
	private async sidePaths(repo: string, hash: string | null) {
		if (hash !== null) return parsePathList(await this.git(repo, ['-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', '--name-only', hash]));
		const [tracked, deleted] = await Promise.all([
			this.git(repo, ['-c', 'core.quotePath=false', 'ls-files', '-z', '--cached']).then(parsePathList),
			this.git(repo, ['-c', 'core.quotePath=false', 'ls-files', '-z', '--deleted']).then(parsePathList)
		]);
		const missing = new Set(deleted);
		return [...new Set(tracked)].filter((file) => !missing.has(file));
	}

	/** A file's text on one side: a commit, or the working tree when NULL. */
	private async content(repo: string, hash: string | null, file: string) {
		if (hash === null) return (await this.readFile(path.join(repo, file))).toString('utf8');
		return this.git(repo, ['show', hash + ':' + file]);
	}

	/** One file's whole content on both sides, as a unified diff with full context. */
	public async file(repo: string, from: string | null, to: string | null, oldPath: string, newPath: string, status: CompareFileStatus, ignoreWhitespace: boolean): Promise<CompareFileContent> {
		if (status === 'U') {
			// The one untracked path that is a folder is a repository nested in this one
			if (await this.isFolder(path.join(repo, newPath))) return { kind: 'folder' };
			const content = await this.readFile(path.join(repo, newPath));
			if (content.length > MAX_DIFF_BYTES) return { kind: 'tooLarge', bytes: content.length };
			if (content.subarray(0, 8000).includes(0)) return { kind: 'binary' };
			return { kind: 'diff', diff: wholeFileDiff(content.toString('utf8'), to === null ? 'added' : 'removed') };
		}
		const sides = diffSides(from, to);
		if (sides === null) return { kind: 'identical' };
		const paths = oldPath === newPath ? [newPath] : [oldPath, newPath];
		const output = await this.git(repo, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', FULL_CONTEXT, ...(ignoreWhitespace ? ['--ignore-all-space'] : []), ...sides, '--', ...paths]);
		if (output.length > MAX_DIFF_BYTES) return { kind: 'tooLarge', bytes: output.length };
		if (/^Binary files .* differ$/m.test(output) || output.includes('\nGIT binary patch')) return { kind: 'binary' };
		if (!/^@@ /m.test(output)) {
			const mode = /^old mode (\d+)\nnew mode (\d+)$/m.exec(output);
			if (mode !== null) return { kind: 'modeOnly', detail: 'File mode changed from ' + mode[1] + ' to ' + mode[2] + '.' };
			// Nothing to diff: show the text itself, and say why the sides match
			const text = await this.content(repo, to, newPath);
			if (text.length > MAX_DIFF_BYTES) return { kind: 'tooLarge', bytes: text.length };
			if (text.substring(0, 8000).includes('\0')) return { kind: 'binary' };
			let reason: 'identical' | 'whitespace' | 'renamed' = oldPath !== newPath ? 'renamed' : 'identical';
			if (reason === 'identical' && ignoreWhitespace) {
				const strict = await this.git(repo, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--quiet', ...sides, '--', ...paths]).then(() => true, () => false);
				if (!strict) reason = 'whitespace';
			}
			return { kind: 'same', diff: wholeFileDiff(text, 'same'), reason };
		}
		return { kind: 'diff', diff: output };
	}
}

/**
 * The revision arguments for `git diff`. The working tree on the right is `git diff A`; on the left it is
 * `git diff -R B`, which shows the same changes in reverse. NULL when both sides are the working tree.
 */
function diffSides(from: string | null, to: string | null): string[] | null {
	if (from === null && to === null) return null;
	if (to === null) return [from!];
	if (from === null) return ['-R', to];
	return [from, to];
}
