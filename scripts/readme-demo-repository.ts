// Builds the fictional "lumen" repository shown in the README screenshots and demo.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PEOPLE = {
	ada: ['Ada Moreno', 'ada@example.com'],
	jonas: ['Jonas Berg', 'jonas@example.com'],
	priya: ['Priya Natarajan', 'priya@example.com'],
	sam: ['Sam Okafor', 'sam@example.com'],
	lena: ['Lena Fischer', 'lena@example.com']
} as const;
type Person = keyof typeof PEOPLE;

// The history spans the days just before `end`, so the dates look recent whenever the media is captured.
export async function createDemoRepository(directory: string, end = new Date()) {
	const repo = path.join(directory, 'lumen');
	const origin = path.join(directory, 'origin.git');
	await rm(directory, { recursive: true, force: true });
	await mkdir(repo, { recursive: true });
	let clock = Math.floor(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - 6, 8, 14) / 1000);
	let who: Person = 'ada';

	async function git(args: string[], cwd = repo, env: Record<string, string> = {}) {
		const child = Bun.spawn(['git', ...args], { cwd, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
		const output = await new Response(child.stdout).text();
		if (await child.exited) throw new Error('git ' + args.join(' ') + ': ' + await new Response(child.stderr).text());
		return output.trim();
	}
	function identity() {
		const [name, email] = PEOPLE[who], date = clock + ' +0100';
		return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date };
	}
	const write = async (file: string, text: string) => {
		await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
		await writeFile(path.join(repo, file), text);
	};
	const edit = async (file: string, change: (text: string) => string) => write(file, change(await readFile(path.join(repo, file), 'utf8')));
	async function commit(author: Person, hours: number, message: string, change: () => Promise<unknown>) {
		who = author; clock += Math.round(hours * 3600);
		await change();
		await git(['add', '-A']);
		await git(['commit', '-q', '-m', message], repo, identity());
	}
	const branch = (name: string, from = 'HEAD') => git(['checkout', '-q', '-b', name, from]);
	const checkout = (name: string) => git(['checkout', '-q', name]);
	async function merge(author: Person, hours: number, name: string) {
		who = author; clock += Math.round(hours * 3600);
		await git(['merge', '-q', '--no-ff', name, '-m', 'Merge branch \'' + name + '\''], repo, identity());
	}
	const tag = (name: string, message: string) => git(['tag', '-a', name, '-m', message], repo, identity());

	await git(['init', '-q', '-b', 'main']);
	for (const [key, value] of [['commit.gpgSign', 'false'], ['tag.gpgSign', 'false'], ['user.name', PEOPLE.ada[0]], ['user.email', PEOPLE.ada[1]]]) await git(['config', key, value]);

	await commit('ada', 0, 'chore: scaffold the lumen notes app', async () => {
		await write('package.json', JSON.stringify({ name: 'lumen', version: '0.1.0', type: 'module', scripts: { build: 'tsc -p .', test: 'vitest run', dev: 'vite' }, dependencies: { marked: '^15.0.0' }, devDependencies: { typescript: '^5.7.0', vite: '^6.0.0', vitest: '^2.1.0' } }, null, '\t') + '\n');
		await write('README.md', '# Lumen\n\nA fast, local-first notebook for Markdown notes.\n');
		await write('.gitignore', 'node_modules/\ndist/\n');
		await write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', strict: true, outDir: 'dist' }, include: ['src'] }, null, '\t') + '\n');
		await write('src/main.ts', 'import { Library } from \'./library\';\nimport { renderNote } from \'./render/markdown\';\n\nconst library = new Library();\n\nexport function open(id: string) {\n\tconst note = library.get(id);\n\tif (!note) return;\n\tdocument.querySelector(\'#note\')!.innerHTML = renderNote(note.body);\n}\n');
		await write('src/library.ts', 'export interface Note {\n\tid: string;\n\ttitle: string;\n\tbody: string;\n\tupdated: number;\n}\n\nexport class Library {\n\tprivate readonly notes = new Map<string, Note>();\n\n\tget(id: string) {\n\t\treturn this.notes.get(id);\n\t}\n\n\tsave(note: Note) {\n\t\tthis.notes.set(note.id, { ...note, updated: Date.now() });\n\t}\n}\n');
		await write('src/render/markdown.ts', 'import { marked } from \'marked\';\n\nexport function renderNote(body: string) {\n\treturn marked.parse(body, { async: false });\n}\n');
	});
	await commit('ada', 3, 'feat(library): list notes by last edit', () => edit('src/library.ts', text => text.replace('\tsave(note', '\tlist() {\n\t\treturn [...this.notes.values()].sort((a, b) => b.updated - a.updated);\n\t}\n\n\tsave(note')));
	await commit('jonas', 7, 'feat(storage): persist notes in IndexedDB\n\nNotes survive a reload. Each note is one record keyed by its id.', () => write('src/storage.ts', 'import type { Note } from \'./library\';\n\nconst DATABASE = \'lumen\';\n\nexport async function openStore() {\n\treturn new Promise<IDBDatabase>((resolve, reject) => {\n\t\tconst request = indexedDB.open(DATABASE, 1);\n\t\trequest.onupgradeneeded = () => request.result.createObjectStore(\'notes\', { keyPath: \'id\' });\n\t\trequest.onsuccess = () => resolve(request.result);\n\t\trequest.onerror = () => reject(request.error);\n\t});\n}\n\nexport async function writeNote(store: IDBDatabase, note: Note) {\n\tstore.transaction(\'notes\', \'readwrite\').objectStore(\'notes\').put(note);\n}\n'));
	await commit('jonas', 2, 'test(storage): cover the round trip', () => write('tests/storage.test.ts', 'import { describe, expect, it } from \'vitest\';\nimport { openStore, writeNote } from \'../src/storage\';\n\ndescribe(\'storage\', () => {\n\tit(\'keeps a note\', async () => {\n\t\tconst store = await openStore();\n\t\tawait writeNote(store, { id: \'a\', title: \'A\', body: \'\', updated: 0 });\n\t\texpect(store.objectStoreNames.contains(\'notes\')).toBe(true);\n\t});\n});\n'));
	await commit('jonas', 4, 'feat(storage): delete notes', () => edit('src/storage.ts', text => text + '\nexport async function deleteNote(store: IDBDatabase, id: string) {\n\tstore.transaction(\'notes\', \'readwrite\').objectStore(\'notes\').delete(id);\n}\n'));
	await commit('ada', 6, 'docs: explain the local-first model', () => edit('README.md', text => text + '\nNotes never leave your device unless you turn on sync.\n\n## Develop\n\n```sh\nnpm install\nnpm run dev\n```\n'));
	await tag('v0.1.0', 'Lumen 0.1.0');

	await branch('feature/themes');
	await commit('priya', 4, 'feat(theme): light and dark palettes', () => write('src/theme/palette.ts', 'export const palettes = {\n\tlight: { background: \'#fbfaf7\', text: \'#2b2a27\', accent: \'#3f6fb5\' },\n\tdark: { background: \'#1d1f22\', text: \'#e4e2dc\', accent: \'#7aa2d6\' }\n} as const;\n\nexport type ThemeName = keyof typeof palettes;\n'));
	await commit('priya', 3, 'feat(theme): follow the system colour scheme', () => write('src/theme/apply.ts', 'import { palettes, type ThemeName } from \'./palette\';\n\nexport function applyTheme(name: ThemeName) {\n\tconst palette = palettes[name];\n\tfor (const [key, value] of Object.entries(palette)) document.documentElement.style.setProperty(\'--\' + key, value);\n}\n\nexport function systemTheme(): ThemeName {\n\treturn matchMedia(\'(prefers-color-scheme: dark)\').matches ? \'dark\' : \'light\';\n}\n'));
	await checkout('main');
	await commit('sam', 2, 'fix(render): keep line breaks inside list items', () => edit('src/render/markdown.ts', text => text.replace('{ async: false }', '{ async: false, breaks: true }')));
	await checkout('feature/themes');
	await commit('priya', 3, 'feat(theme): remember the chosen theme', () => edit('src/theme/apply.ts', text => text + '\nexport function savedTheme(): ThemeName {\n\treturn (localStorage.getItem(\'theme\') as ThemeName | null) ?? systemTheme();\n}\n'));
	await checkout('main');
	await merge('ada', 5, 'feature/themes');

	await branch('feature/search');
	await commit('lena', 3, 'feat(search): index titles and bodies', () => write('src/search/index.ts', 'import type { Note } from \'../library\';\n\nexport class SearchIndex {\n\tprivate readonly terms = new Map<string, Set<string>>();\n\n\tadd(note: Note) {\n\t\tfor (const term of tokens(note.title + \' \' + note.body)) {\n\t\t\tif (!this.terms.has(term)) this.terms.set(term, new Set());\n\t\t\tthis.terms.get(term)!.add(note.id);\n\t\t}\n\t}\n\n\tfind(query: string) {\n\t\tconst [first, ...rest] = tokens(query).map(term => this.terms.get(term) ?? new Set<string>());\n\t\treturn [...(first ?? [])].filter(id => rest.every(ids => ids.has(id)));\n\t}\n}\n\nfunction tokens(text: string) {\n\treturn text.toLowerCase().split(/\\W+/).filter(Boolean);\n}\n'));
	await commit('lena', 5, 'feat(search): search box with keyboard shortcut', () => edit('src/main.ts', text => text.replace('import { renderNote } from \'./render/markdown\';\n', 'import { renderNote } from \'./render/markdown\';\nimport { SearchIndex } from \'./search/index\';\n').replace('const library = new Library();\n', 'const library = new Library();\nconst search = new SearchIndex();\n\ndocument.addEventListener(\'keydown\', event => {\n\tif ((event.ctrlKey || event.metaKey) && event.key === \'k\') document.querySelector<HTMLInputElement>(\'#search\')!.focus();\n});\n')));
	await checkout('main');
	await commit('jonas', 1, 'chore(deps): update marked to 15.0.4', () => edit('package.json', text => text.replace('^15.0.0', '^15.0.4')));
	await checkout('feature/search');
	await commit('lena', 3, 'test(search): every term must match', () => write('tests/search.test.ts', 'import { expect, it } from \'vitest\';\nimport { SearchIndex } from \'../src/search/index\';\n\nit(\'needs every term\', () => {\n\tconst index = new SearchIndex();\n\tindex.add({ id: \'1\', title: \'Garden plan\', body: \'tomatoes and basil\', updated: 0 });\n\tindex.add({ id: \'2\', title: \'Shopping\', body: \'basil\', updated: 0 });\n\texpect(index.find(\'basil garden\')).toEqual([\'1\']);\n});\n'));
	await checkout('main');
	await merge('ada', 3, 'feature/search');
	await commit('ada', 1, 'chore(release): 0.2.0', () => edit('package.json', text => text.replace('"0.1.0"', '"0.2.0"')));
	await tag('v0.2.0', 'Lumen 0.2.0');

	await commit('jonas', 8, 'refactor(storage): move IndexedDB code into its own folder', async () => {
		await mkdir(path.join(repo, 'src', 'storage'));
		await git(['mv', 'src/storage.ts', 'src/storage/indexeddb.ts']);
		await edit('src/storage/indexeddb.ts', text => text.replace('from \'./library\'', 'from \'../library\''));
		await edit('tests/storage.test.ts', text => text.replace('\'../src/storage\'', '\'../src/storage/indexeddb\''));
	});

	await commit('sam', 6, 'fix(storage): close the database when the tab hides\n\nAn open connection blocked version upgrades from a second tab.', () => edit('src/storage/indexeddb.ts', text => text + '\nexport function closeOnHide(store: IDBDatabase) {\n\tdocument.addEventListener(\'visibilitychange\', () => {\n\t\tif (document.visibilityState === \'hidden\') store.close();\n\t});\n}\n'));
	await branch('feature/sync');
	await commit('jonas', 3, 'feat(sync): push changed notes to the server', () => write('src/sync/client.ts', 'import type { Note } from \'../library\';\n\nexport class SyncClient {\n\tconstructor(private readonly endpoint: URL) {}\n\n\tasync push(notes: Note[]) {\n\t\tconst response = await fetch(new URL(\'notes\', this.endpoint), {\n\t\t\tmethod: \'POST\',\n\t\t\theaders: { \'content-type\': \'application/json\' },\n\t\t\tbody: JSON.stringify(notes)\n\t\t});\n\t\tif (!response.ok) throw new Error(\'Sync failed: \' + response.status);\n\t}\n}\n'));
	await checkout('main');
	await branch('feature/live-preview');
	await commit('priya', 2, 'feat(editor): split view with live preview\n\nThe editor shows the Markdown source on the left and the rendered note on the right. The preview updates as you type.\n\nCloses #42.', async () => {
		await write('src/editor/preview.ts', 'import { renderNote } from \'../render/markdown\';\n\nexport function livePreview(source: HTMLTextAreaElement, target: HTMLElement) {\n\tconst update = () => { target.innerHTML = renderNote(source.value); };\n\tsource.addEventListener(\'input\', update);\n\tupdate();\n}\n');
		await write('src/editor/preview.css', '.editor {\n\tdisplay: flex;\n}\n\n.preview {\n\toverflow-y: auto;\n\tcolor: var(--text);\n}\n');
		await write('tests/preview.test.ts', 'import { expect, it } from \'vitest\';\nimport { livePreview } from \'../src/editor/preview\';\n\nit(\'renders while typing\', () => {\n\tconst source = document.createElement(\'textarea\'), target = document.createElement(\'div\');\n\tlivePreview(source, target);\n\tsource.value = \'# Hello\';\n\tsource.dispatchEvent(new Event(\'input\'));\n\texpect(target.innerHTML).toContain(\'<h1\');\n});\n');
		await edit('src/main.ts', text => text.replace('import { renderNote } from \'./render/markdown\';\n', 'import { livePreview } from \'./editor/preview\';\nimport { renderNote } from \'./render/markdown\';\n').replace('\tdocument.querySelector(\'#note\')!.innerHTML = renderNote(note.body);\n', '\tconst source = document.querySelector<HTMLTextAreaElement>(\'#source\')!;\n\tsource.value = note.body;\n\tlivePreview(source, document.querySelector(\'#note\')!);\n'));
		await edit('README.md', text => text.replace('A fast, local-first notebook for Markdown notes.', 'A fast, local-first notebook for Markdown notes, with a live preview beside the source.'));
	});
	await checkout('feature/sync');
	await commit('jonas', 3, 'feat(sync): pull remote notes and merge by timestamp', () => edit('src/sync/client.ts', text => text.replace(/\n}\n$/, '\n\n\tasync pull(since: number): Promise<Note[]> {\n\t\tconst response = await fetch(new URL(\'notes?since=\' + since, this.endpoint));\n\t\treturn response.json();\n\t}\n}\n')));
	await checkout('main');
	await branch('fix/anchor-links');
	await commit('sam', 4, 'fix(render): give headings stable anchor ids\n\nLinks to a heading broke whenever the note was re-rendered.', () => write('src/render/markdown.ts', 'import { marked } from \'marked\';\n\nconst renderer = new marked.Renderer();\nrenderer.heading = ({ text, depth }) => `<h${depth} id="${slug(text)}">${text}</h${depth}>`;\n\nexport function renderNote(body: string) {\n\treturn marked.parse(body, { async: false, breaks: true, renderer });\n}\n\nexport function slug(heading: string) {\n\treturn heading.toLowerCase().trim().replace(/[^a-z0-9]+/g, \'-\').replace(/^-|-$/g, \'\');\n}\n'));
	await checkout('feature/live-preview');
	await commit('priya', 5, 'feat(editor): sync scroll between source and preview', () => edit('src/editor/preview.ts', text => text + '\nexport function syncScroll(source: HTMLElement, target: HTMLElement) {\n\tsource.addEventListener(\'scroll\', () => {\n\t\tconst ratio = source.scrollTop / (source.scrollHeight - source.clientHeight);\n\t\ttarget.scrollTop = ratio * (target.scrollHeight - target.clientHeight);\n\t});\n}\n'));
	await checkout('main');
	await merge('ada', 4, 'fix/anchor-links');
	await checkout('feature/sync');
	await commit('jonas', 6, 'fix(sync): retry with backoff when offline', () => edit('src/sync/client.ts', text => text.replace('\t\tif (!response.ok) throw new Error(\'Sync failed: \' + response.status);', '\t\tif (response.status === 503) return retry(() => this.push(notes));\n\t\tif (!response.ok) throw new Error(\'Sync failed: \' + response.status);') + '\nasync function retry<T>(task: () => Promise<T>, attempt = 1): Promise<T> {\n\tawait new Promise(resolve => setTimeout(resolve, 2 ** attempt * 250));\n\treturn task();\n}\n'));
	await checkout('feature/live-preview');
	await commit('priya', 3, 'style(editor): show the preview beside the source', () => edit('src/editor/preview.css', text => text.replace('\tdisplay: flex;\n', '\tdisplay: grid;\n\tgrid-template-columns: 1fr 1fr;\n\tgap: 24px;\n')));
	await checkout('main');
	await commit('ada', 2, 'docs: document the keyboard shortcuts', () => edit('README.md', text => text + '\n## Shortcuts\n\n| Keys | Action |\n| --- | --- |\n| Ctrl+K | Search notes |\n| Ctrl+N | New note |\n'));
	await commit('lena', 3, 'perf(search): reuse the index between sessions', () => edit('src/search/index.ts', text => text.replace('\tfind(query', '\ttoJSON() {\n\t\treturn [...this.terms].map(([term, ids]) => [term, [...ids]]);\n\t}\n\n\tfind(query')));
	await tag('v0.3.0-beta.1', 'Lumen 0.3.0 beta 1');
	await checkout('feature/live-preview');
	await commit('priya', 2, 'perf(editor): render the preview once per frame', () => edit('src/editor/preview.ts', text => text.replace('\tconst update = () => { target.innerHTML = renderNote(source.value); };', '\tlet frame = 0;\n\tconst update = () => {\n\t\tcancelAnimationFrame(frame);\n\t\tframe = requestAnimationFrame(() => { target.innerHTML = renderNote(source.value); });\n\t};')));

	// Publish to a remote, then leave some work unpushed and some branches only on the remote.
	await git(['init', '-q', '--bare', origin], directory);
	await git(['remote', 'add', 'origin', origin]);
	await git(['push', '-q', 'origin', 'main', 'feature/live-preview', 'feature/sync', '--tags']);
	await git(['branch', '-q', '-u', 'origin/main', 'main']);
	await git(['branch', '-q', '-u', 'origin/feature/live-preview', 'feature/live-preview']);
	await git(['branch', '-q', '-D', 'feature/sync', 'feature/themes', 'feature/search', 'fix/anchor-links']);
	await branch('feature/search-ranking', 'main');
	await commit('lena', 2, 'feat(search): rank title matches above body matches', () => edit('src/search/index.ts', text => text.replace('\tfind(query', '\tscore(id: string, query: string, titles: Map<string, string>) {\n\t\treturn tokens(query).filter(term => titles.get(id)?.toLowerCase().includes(term)).length;\n\t}\n\n\tfind(query')));
	await commit('lena', 3, 'test(search): titles outrank bodies', () => edit('tests/search.test.ts', text => text + '\nit(\'ranks titles first\', () => {\n\tconst index = new SearchIndex();\n\tindex.add({ id: \'1\', title: \'Basil\', body: \'\', updated: 0 });\n\texpect(index.find(\'basil\')).toEqual([\'1\']);\n});\n'));
	await checkout('feature/live-preview');
	await commit('priya', 1, 'fix(editor): keep the caret when the preview refreshes', () => edit('src/editor/preview.ts', text => text.replace('\tsource.addEventListener(\'input\', update);', '\tsource.addEventListener(\'input\', update, { passive: true });')));

	// A stash and some uncommitted work on the checked-out branch.
	await edit('src/editor/preview.css', text => text.replace('gap: 24px;', 'gap: 32px;'));
	who = 'priya'; clock += 3600;
	await git(['stash', 'push', '-q', '-m', 'wider gutter experiment'], repo, identity());
	await edit('src/editor/preview.ts', text => text + '\nexport function wordCount(text: string) {\n\treturn text.trim().split(/\\s+/).filter(Boolean).length;\n}\n');
	await write('src/editor/toolbar.ts', 'export const actions = [\'bold\', \'italic\', \'link\', \'code\'] as const;\n');
	return repo;
}
