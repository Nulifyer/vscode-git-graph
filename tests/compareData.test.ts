import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CompareData } from '../src/compareData';
import { WORKING_TREE, parseUnifiedDiff } from '../src/utils/compareModel';

const execute = promisify(execFile);
let directory: string, repo: string, data: CompareData;
const git = async (args: string[], cwd = repo) => (await execute('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 })).stdout;
const write = (file: string, content: string) => mkdir(path.dirname(path.join(repo, file)), { recursive: true }).then(() => writeFile(path.join(repo, file), content));
const commit = async (message: string) => {
	await git(['add', '--all']);
	await git(['commit', '-m', message]);
};

beforeEach(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'git-graphity-compare-'));
	repo = path.join(directory, 'repo');
	await mkdir(repo);
	await git(['init', '-b', 'main']);
	await git(['config', 'user.name', 'Fixture']);
	await git(['config', 'user.email', 'fixture@example.test']);
	await git(['config', 'commit.gpgSign', 'false']);
	await git(['config', 'core.autocrlf', 'false']);
	data = new CompareData((cwd, args) => git(args, cwd));
	await write('src/keep.ts', 'same\n');
	await write('src/change.ts', 'one\ntwo\nthree\n');
	await write('docs/old-name.md', 'a\nb\nc\nd\ne\nf\n');
	await write('gone.txt', 'bye\n');
	await commit('Base');
	await git(['tag', '-a', 'v1', '-m', 'First release']);
	await git(['checkout', '-b', 'feature']);
	await write('src/change.ts', 'one\nTWO\nthree\n');
	await git(['mv', 'docs/old-name.md', 'docs/new-name.md']);
	await git(['rm', '-q', 'gone.txt']);
	await write('src/added.ts', 'new\n');
	await commit('Feature work');
});
afterEach(async () => {
	await rm(directory, { recursive: true, force: true });
});

it('compares a tag with a branch: changes and renames, and lists both full trees on request', async () => {
	const result = await data.compare(repo, 'v1', 'feature', 'all', true);
	expect(result.left).toMatchObject({ rev: 'v1', kind: 'tag', label: 'v1', subject: 'Base' });
	expect(result.right).toMatchObject({ rev: 'feature', kind: 'branch', label: 'feature', subject: 'Feature work' });
	expect(result.modesEqual).toBe(true);
	const byPath = Object.fromEntries(result.entries.map((entry) => [entry.newPath, entry]));
	expect(byPath['src/change.ts']).toEqual({ status: 'M', oldPath: 'src/change.ts', newPath: 'src/change.ts', additions: 1, deletions: 1 });
	expect(byPath['docs/new-name.md']).toMatchObject({ status: 'R', oldPath: 'docs/old-name.md' });
	expect(byPath['gone.txt']).toMatchObject({ status: 'D' });
	expect(byPath['src/added.ts']).toMatchObject({ status: 'A', additions: 1, deletions: 0 });
	expect(result).not.toHaveProperty('leftPaths');
	expect(result.absentFolders).toEqual({ left: [], right: [] });
	const paths = await data.paths(repo, result.from, result.to);
	expect([...paths.left].sort()).toEqual(['docs/old-name.md', 'gone.txt', 'src/change.ts', 'src/keep.ts']);
	expect([...paths.right].sort()).toEqual(['docs/new-name.md', 'src/added.ts', 'src/change.ts', 'src/keep.ts']);
});

it('shows only what the right side changed since the branches diverged', async () => {
	await git(['checkout', '-q', 'main']);
	await write('main-only.txt', 'main\n');
	await commit('Main moves on');
	const all = await data.compare(repo, 'main', 'feature', 'all', true);
	const since = await data.compare(repo, 'main', 'feature', 'since', true);
	expect(all.modesEqual).toBe(false);
	expect(all.entries.some((entry) => entry.newPath === 'main-only.txt')).toBe(true);
	expect(since.mode).toBe('since');
	expect(since.from).toBe(since.base);
	expect(since.entries.some((entry) => entry.newPath === 'main-only.txt')).toBe(false);
	expect(since.entries.map((entry) => entry.newPath).sort()).toEqual(['docs/new-name.md', 'gone.txt', 'src/added.ts', 'src/change.ts']);
});

it('compares with the working tree on either side, including untracked files', async () => {
	await write('src/keep.ts', 'edited\n');
	await write('scratch.txt', 'untracked\n');
	const right = await data.compare(repo, 'HEAD', WORKING_TREE, 'all', true);
	expect(right.to).toBeNull();
	expect(right.right.kind).toBe('workingTree');
	expect(right.entries).toEqual(expect.arrayContaining([
		expect.objectContaining({ status: 'M', newPath: 'src/keep.ts' }),
		expect.objectContaining({ status: 'U', newPath: 'scratch.txt' })
	]));
	// The working tree's list holds tracked files that are still on disk; untracked files arrive as changes
	await rm(path.join(repo, 'src/change.ts'));
	const paths = await data.paths(repo, right.from, right.to);
	expect([...paths.right].sort()).toEqual(['docs/new-name.md', 'src/added.ts', 'src/keep.ts']);
	expect(paths.left).toContain('src/change.ts');
	await git(['checkout', '--', 'src/change.ts']);

	const left = await data.compare(repo, WORKING_TREE, 'v1', 'all', true);
	expect(left.from).toBeNull();
	// Reading from the working tree to v1: what v1 has that the working tree lacks was "added"
	expect(left.entries).toEqual(expect.arrayContaining([
		expect.objectContaining({ status: 'A', newPath: 'gone.txt' }),
		expect.objectContaining({ status: 'D', newPath: 'src/added.ts' }),
		expect.objectContaining({ status: 'R', oldPath: 'docs/new-name.md', newPath: 'docs/old-name.md' })
	]));
	expect(left.entries).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'U', newPath: 'scratch.txt' })]));

	// Both sides the working tree: nothing to compare, and one list serves both sides
	const same = await data.compare(repo, WORKING_TREE, WORKING_TREE, 'all', true);
	expect(same.entries).toEqual([]);
	const samePaths = await data.paths(repo, null, null);
	expect(samePaths.right).toBe(samePaths.left);

	const hidden = await data.compare(repo, 'HEAD', WORKING_TREE, 'all', false);
	expect(hidden.entries.some((entry) => entry.status === 'U')).toBe(false);
});

it('names the folders that hold changes but are missing on one side', async () => {
	await write('brand/new/file.ts', 'x\n');
	await write('src/deep/more.ts', 'x\n');
	await git(['rm', '-rq', 'docs']);
	await commit('Folders come and go');
	const result = await data.compare(repo, 'v1', 'feature', 'all', true);
	expect({ left: [...result.absentFolders.left].sort(), right: [...result.absentFolders.right].sort() }).toEqual({ left: ['brand/', 'brand/new/', 'src/deep/'], right: ['docs/'] });

	// The working tree is checked on disk, so a folder of untracked files counts
	await write('scratch/notes.txt', 'untracked\n');
	await rm(path.join(repo, 'brand'), { recursive: true });
	const working = await data.compare(repo, 'v1', WORKING_TREE, 'all', true);
	expect(working.absentFolders.left).toEqual(expect.arrayContaining(['scratch/', 'src/deep/']));
	expect(working.absentFolders.right).toEqual(['docs/']);
	const reversed = await data.compare(repo, WORKING_TREE, 'v1', 'all', true);
	expect([...reversed.absentFolders.left].sort()).toEqual(['docs/']);
	expect(reversed.absentFolders.right).toEqual(expect.arrayContaining(['scratch/', 'src/deep/']));
});

it('returns one file as a full-context diff that aligns side by side', async () => {
	const content = await data.file(repo, (await git(['rev-parse', 'v1^{commit}'])).trim(), (await git(['rev-parse', 'feature'])).trim(), 'src/change.ts', 'src/change.ts', 'M', false);
	expect(content.kind).toBe('diff');
	if (content.kind !== 'diff') return;
	const parsed = parseUnifiedDiff(content.diff);
	expect(parsed.rows.map((row) => [row.left?.text ?? null, row.right?.text ?? null])).toEqual([['one', 'one'], ['two', 'TWO'], ['three', 'three']]);
	expect(parsed.blocks).toEqual([{ row: 1, kind: 'M' }]);
});

it('reads renames, untracked files, binary files and whitespace-only changes', async () => {
	const v1 = (await git(['rev-parse', 'v1^{commit}'])).trim(), feature = (await git(['rev-parse', 'feature'])).trim();
	const renamed = await data.file(repo, v1, feature, 'docs/old-name.md', 'docs/new-name.md', 'R', false);
	expect(renamed).toMatchObject({ kind: 'same', reason: 'renamed' });
	if (renamed.kind === 'same') expect(parseUnifiedDiff(renamed.diff).rows).toHaveLength(6);
	expect(await data.file(repo, v1, feature, 'src/keep.ts', 'src/keep.ts', 'M', false)).toEqual({ kind: 'same', diff: '@@ -1,1 +1,1 @@\n same\n', reason: 'identical' });

	await write('notes.txt', 'line one\nline two\n');
	const untracked = await data.file(repo, feature, null, 'notes.txt', 'notes.txt', 'U', false);
	expect(untracked).toEqual({ kind: 'diff', diff: '@@ -0,0 +1,2 @@\n+line one\n+line two\n' });

	// Git lists a repository nested in this one as one untracked folder
	await mkdir(path.join(repo, 'nested'));
	await git(['init', '-b', 'main'], path.join(repo, 'nested'));
	await writeFile(path.join(repo, 'nested', 'inner.txt'), 'inner\n');
	const nested = (await data.compare(repo, 'feature', WORKING_TREE, 'all', true)).entries.filter((entry) => entry.status === 'U').map((entry) => entry.newPath);
	expect(nested).toEqual(['nested', 'notes.txt']);
	expect(await data.file(repo, feature, null, 'nested', 'nested', 'U', false)).toEqual({ kind: 'folder' });
	await rm(path.join(repo, 'nested'), { recursive: true });

	await writeFile(path.join(repo, 'image.bin'), Buffer.from([0, 1, 2, 3, 0, 5]));
	await commit('Binary');
	await writeFile(path.join(repo, 'image.bin'), Buffer.from([0, 9, 9, 3, 0, 5]));
	expect(await data.file(repo, 'HEAD', null, 'image.bin', 'image.bin', 'M', false)).toEqual({ kind: 'binary' });

	await write('src/keep.ts', 'same   \n');
	expect((await data.file(repo, 'HEAD', null, 'src/keep.ts', 'src/keep.ts', 'M', false)).kind).toBe('diff');
	expect(await data.file(repo, 'HEAD', null, 'src/keep.ts', 'src/keep.ts', 'M', true)).toMatchObject({ kind: 'same', reason: 'whitespace' });
});

it('explains a side that does not resolve, and lists refs and recent commits', async () => {
	await expect(data.compare(repo, 'no-such-branch', 'feature', 'all', true)).rejects.toThrow('“no-such-branch” isn\'t a branch, tag or commit in this repository.');
	await expect(data.resolve(repo, '--output=x')).rejects.toThrow('isn\'t a branch, tag or commit');
	const refs = await data.getRefs(repo);
	expect(refs.headBranch).toBe('feature');
	expect(refs.refs.map((ref) => ref.kind + ':' + ref.name).sort()).toEqual(['branch:feature', 'branch:main', 'tag:v1']);
	expect(refs.refs.find((ref) => ref.name === 'v1')!.hash).toBe((await git(['rev-parse', 'v1^{commit}'])).trim());
	expect(refs.commits.map((commit) => commit.subject)).toEqual(['Feature work', 'Base']);
	const commitSide = await data.resolve(repo, refs.commits[1].hash.substring(0, 10));
	expect(commitSide).toMatchObject({ kind: 'commit', label: refs.commits[1].hash.substring(0, 8), subject: 'Base' });
});
