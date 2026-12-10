import { HistorySearch } from './historySearch';

/** A path the graph can be filtered to. */
export interface PathEntry {
	/** Repository-relative path. Folders have no trailing slash. */
	readonly path: string;
	readonly kind: 'file' | 'folder';
	/** The path isn't tracked at HEAD: recent history deleted it or renamed it away. */
	readonly historyOnly: boolean;
}

export interface PathSuggestion {
	readonly entry: PathEntry;
	/** Positions in `entry.path` that the query matched. */
	readonly positions: Set<number>;
}

export interface PathIndex {
	readonly entries: ReadonlyArray<PathEntry>;
	readonly basenames: ReadonlySet<string>;
	/** Each path by its lower case form, a current path before one only in history. */
	readonly byPath: ReadonlyMap<string, PathEntry>;
	readonly search: HistorySearch<PathEntry>;
}

/**
 * Index the files tracked at HEAD, their folders, and the paths that exist only in history.
 * @param files The files tracked at HEAD.
 * @param historyOnly The paths that exist only in history.
 * @returns The index.
 */
export function buildPathIndex(files: ReadonlyArray<string>, historyOnly: ReadonlyArray<string>): PathIndex {
	const entries: PathEntry[] = [], folders = new Set<string>(), basenames = new Set<string>();
	for (const file of files) {
		entries.push({ path: file, kind: 'file', historyOnly: false });
		basenames.add(basename(file).toLowerCase());
		for (let i = file.lastIndexOf('/'); i > 0; i = file.lastIndexOf('/', i - 1)) {
			const folder = file.substring(0, i);
			if (folders.has(folder)) break;
			folders.add(folder);
		}
	}
	for (const folder of folders) entries.push({ path: folder, kind: 'folder', historyOnly: false });
	for (const file of historyOnly) entries.push({ path: file, kind: 'file', historyOnly: true });
	const byPath = new Map<string, PathEntry>();
	for (const entry of entries) {
		const key = entry.path.toLowerCase();
		if (!byPath.has(key)) byPath.set(key, entry);
	}
	// A folder is searched with a trailing slash, so text ending in one still finds it
	return { entries, basenames, byPath, search: new HistorySearch(entries, (entry) => entry.kind === 'folder' ? entry.path + '/' : entry.path) };
}

/**
 * Suggest paths matching a query, best match first. Paths tracked at HEAD come before paths that exist only in history.
 * @param index The path index.
 * @param query The text typed in the omnibox.
 * @param limit The most suggestions to return.
 * @returns The suggestions.
 */
export function suggestPaths(index: PathIndex, query: string, limit: number): PathSuggestion[] {
	const text = query.trim();
	if (text === '' || isPathPattern(text)) return [];
	let hits: PathSuggestion[];
	try {
		hits = index.search.find(text, 'fuzzy', false, limit * 4).map((hit) => ({ entry: hit.item, positions: hit.positions }));
	} catch (_) {
		return [];
	}
	// fzf gives a folder and the files in it the same score, and returns only the best few, so a path typed in full is
	// looked up and put first. Otherwise a folder with many files, such as "t/", could be left out.
	const exact = index.byPath.get(text.replace(/\/+$/, '').toLowerCase());
	if (exact !== undefined) {
		hits = [{ entry: exact, positions: new Set(exact.path.split('').map((_, i) => i)) }].concat(hits.filter((hit) => hit.entry !== exact));
	}
	const current = hits.filter((hit) => !hit.entry.historyOnly).slice(0, limit), past = hits.filter((hit) => hit.entry.historyOnly);
	// A path that only exists in history is easy to miss, so keep room for one even when current paths fill the list.
	return current.concat(past.slice(0, Math.max(limit - current.length, 1)));
}

/**
 * Does the text use the wildcards of a pathspec pattern.
 * @param text The text typed in the omnibox.
 */
export function isPathPattern(text: string) {
	return /[*?]/.test(text);
}

/**
 * Should the omnibox highlight a path suggestion first, so Enter filters the graph instead of finding commits.
 * Text that contains a slash, a wildcard or a file extension is a path. While a filter is set, that is the only rule, so text
 * typed to find commits inside the filter keeps finding them. Without a filter, text that starts a file's name also counts.
 * @param text The text typed in the omnibox.
 * @param index The path index, or NULL while paths are loading.
 * @param filterActive Is the graph currently filtered to a path.
 */
export function prefersPath(text: string, index: PathIndex | null, filterActive: boolean) {
	const value = text.trim();
	if (value === '') return false;
	if (value.includes('/') || isPathPattern(value) || /\.[A-Za-z0-9]{1,8}$/.test(value)) return true;
	if (filterActive || index === null || value.length < 3 || /\s/.test(value)) return false;
	const lower = value.toLowerCase();
	for (const name of index.basenames) {
		if (name.startsWith(lower)) return true;
	}
	return false;
}

/**
 * Split a path into its folder and its last segment.
 * @param path The path.
 */
export function splitPath(path: string) {
	const i = path.lastIndexOf('/');
	return { dir: i > -1 ? path.substring(0, i + 1) : '', base: i > -1 ? path.substring(i + 1) : path };
}

function basename(path: string) {
	return path.substring(path.lastIndexOf('/') + 1);
}
