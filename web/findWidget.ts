const CLASS_FIND_CURRENT_COMMIT = 'findCurrentCommit';
const CLASS_FIND_MATCH = 'findMatch';
const OMNIBOX_PATH_ROWS = 5;
const OMNIBOX_COMMIT_ROWS = 3;
const OMNIBOX_PATHS_MAX_AGE = 60000;

interface FindWidgetState {
	readonly text: string;
	readonly currentHash: string | null;
	readonly visible: boolean;
	readonly fuzzy?: boolean;
}

type OmniboxRow =
	{ readonly kind: 'path', readonly path: string, readonly pathKind: 'file' | 'folder', readonly historyOnly: boolean, readonly positions: Set<number> } |
	{ readonly kind: 'pattern', readonly pattern: string } |
	{ readonly kind: 'commit', readonly hash: string } |
	{ readonly kind: 'searchAll' };

/**
 * Implements the omnibox in the Git Graphity View's top bar. One field finds commits in the loaded graph and filters the graph
 * to a file, a folder or a pattern. While the field has focus, a list suggests paths to filter to, the loaded commits that
 * match, and a search of the whole history.
 */
class FindWidget {
	private readonly view: GitGraphityView;
	private text: string = '';
	private matches: { hash: string, elem: HTMLElement | null }[] = [];
	private position: number = -1;
	private fuzzy = true;
	private byHash = new Map<string, { hash: string; elem: HTMLElement | null }>();
	private visibleMatches: { hash: string; elem: HTMLElement | null }[] = [];
	private activeCache: unknown = null;
	private searchGeneration = 0;
	private searchAbort: AbortController | null = null;
	private searchIndex: { commits: ReadonlyArray<GG.GitCommit>; key: string; index: InstanceType<typeof HistorySearch<GG.GitCommit>> } | null = null;
	private matchCache: { commits: ReadonlyArray<GG.GitCommit>; key: string; promise: Promise<string[]> } | null = null;
	private searching = false;
	private error: string | null = null;

	/** Only path suggestions are listed, after choosing "File history…" or clicking the filtered path. */
	private pathsOnly = false;
	private paths: { repo: string, files: ReadonlyArray<string>, historyOnly: ReadonlyArray<string>, index: PathIndex | null, requestedAt: number } | null = null;
	private rows: OmniboxRow[] = [];
	private activeRow = -1;
	private activeRowChosen = false;
	private listOpen = false;
	private inputTimeout: ReturnType<typeof setTimeout> | null = null;

	private readonly boxElem: HTMLElement;
	private readonly inputElem: HTMLInputElement;
	private readonly listElem: HTMLElement;
	private readonly positionElem: HTMLElement;
	private readonly prevElem: HTMLButtonElement;
	private readonly nextElem: HTMLButtonElement;
	private readonly clearElem: HTMLButtonElement;

	/**
	 * Construct a new FindWidget instance.
	 * @param view The Git Graphity View that the FindWidget is for.
	 * @returns The FindWidget instance.
	 */
	constructor(view: GitGraphityView) {
		this.view = view;
		this.boxElem = document.getElementById('omnibox')!;
		this.boxElem.innerHTML = '<span class="omniboxIcon" aria-hidden="true">' + SVG_ICONS.search + '</span>' +
			'<input id="findInput" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="omniboxList" autocomplete="off" spellcheck="false"/>' +
			'<span id="findPosition" role="status"></span>' +
			'<button id="findPrev" class="omniboxButton" type="button" title="Previous match (Shift+Enter)" aria-label="Previous match">' + SVG_ICONS.arrowUp + '</button>' +
			'<button id="findNext" class="omniboxButton" type="button" title="Next match (Enter)" aria-label="Next match">' + SVG_ICONS.arrowDown + '</button>' +
			'<button id="findClose" class="omniboxButton" type="button" title="Clear (Escape)" aria-label="Clear">' + SVG_ICONS.close + '</button>' +
			'<div id="omniboxList" class="omniboxList" role="listbox" aria-label="Suggestions" hidden></div>';

		this.inputElem = <HTMLInputElement>document.getElementById('findInput')!;
		this.listElem = document.getElementById('omniboxList')!;
		this.positionElem = document.getElementById('findPosition')!;
		this.prevElem = <HTMLButtonElement>document.getElementById('findPrev')!;
		this.nextElem = <HTMLButtonElement>document.getElementById('findNext')!;
		this.clearElem = <HTMLButtonElement>document.getElementById('findClose')!;

		this.inputElem.addEventListener('input', () => this.onInput());
		this.inputElem.addEventListener('keydown', (e) => this.onKeydown(e));
		this.inputElem.addEventListener('focus', () => {
			this.requestPaths();
			if (this.text !== '' || this.pathsOnly) this.openList();
		});
		this.inputElem.addEventListener('blur', () => {
			this.closeList();
			if (this.pathsOnly && this.text === '') { this.pathsOnly = false; this.renderPlaceholder(); }
		});
		this.inputElem.addEventListener('click', () => {
			if (!this.listOpen && (this.text !== '' || this.pathsOnly)) this.openList();
		});

		// Keep focus in the field while the list and the field's buttons are used
		for (const elem of [this.listElem, this.prevElem, this.nextElem, this.clearElem]) {
			elem.addEventListener('mousedown', (e) => e.preventDefault());
		}
		this.listElem.addEventListener('click', (e) => {
			const target = <HTMLElement>e.target;
			const option = target.closest<HTMLElement>('.omniboxOption');
			if (option !== null && typeof option.dataset.row !== 'undefined') {
				this.choose(Number(option.dataset.row));
				return;
			}
			const toggle = target.closest<HTMLElement>('.omniboxToggle');
			if (toggle !== null) this.toggleOption(toggle.dataset.option!);
		});
		this.listElem.addEventListener('mousemove', (e) => {
			const option = (<HTMLElement>e.target).closest<HTMLElement>('.omniboxOption');
			if (option !== null && Number(option.dataset.row) !== this.activeRow) {
				this.activeRowChosen = true;
				this.setActiveRow(Number(option.dataset.row));
			}
		});
		this.prevElem.addEventListener('click', () => this.prev());
		this.nextElem.addEventListener('click', () => this.next());
		this.clearElem.addEventListener('click', () => {
			this.clear();
			this.inputElem.focus();
		});

		this.renderPlaceholder();
		this.renderFindState();
	}

	/**
	 * Focus the omnibox, selecting its text.
	 * @param pathsOnly List only path suggestions.
	 * @param text The text to put in the field, or undefined to keep its text.
	 */
	public show(pathsOnly: boolean = false, text?: string) {
		this.pathsOnly = pathsOnly;
		if (typeof text === 'string') {
			this.inputElem.value = text;
			this.setText(text);
		}
		this.renderPlaceholder();
		this.inputElem.focus();
		this.inputElem.select();
		if (this.text !== '' || this.pathsOnly) this.openList();
	}

	/**
	 * Clear the omnibox's text and the find matches.
	 */
	public close() {
		this.clear();
	}

	/**
	 * Refresh the find matches after the commits have changed.
	 */
	public refresh() {
		if (this.text !== '' && !this.pathsOnly) {
			this.findMatches(this.getCurrentHash(), false);
		}
	}

	/**
	 * Set the colours used to indicate the find matches.
	 * @param colour The base colour for the find matches.
	 */
	public setColour(colour: string) {
		document.body.style.setProperty('--git-graphity-findMatch', colour);
		document.body.style.setProperty('--git-graphity-findMatchCommit', modifyColourOpacity(colour, 0.5));
	}

	/**
	 * Update the placeholder after the graph's path filter has changed.
	 */
	public renderPlaceholder() {
		const filter = this.view.getPathFilter();
		this.inputElem.placeholder = this.pathsOnly
			? 'Filter the graph to a file or folder'
			: filter !== null
				? 'Find in ' + (filter.kind === 'pattern' ? filter.path : splitPath(filter.path).base + (filter.kind === 'folder' ? '/' : '')) + ' history'
				: 'Find commits, or filter to a file';
		this.inputElem.setAttribute('aria-label', this.inputElem.placeholder);
	}

	/**
	 * Receive the repository's paths for the suggestions.
	 * @param msg The message containing the paths.
	 */
	public loadPaths(msg: GG.ResponseLoadRepoPaths) {
		if (this.paths === null || this.paths.repo !== msg.repo) return;
		// The tracked files arrive first, and the paths in history follow. Until they do, the previous ones are kept.
		const files = msg.files ?? this.paths.files, historyOnly = msg.historyOnly ?? this.paths.historyOnly;
		this.paths = { repo: msg.repo, files: files, historyOnly: historyOnly, index: buildPathIndex(files, historyOnly), requestedAt: this.paths.requestedAt };
		if (this.listOpen) this.renderList();
	}


	/* State */

	/**
	 * Get the current state of the Find Widget.
	 */
	public getState(): FindWidgetState {
		return {
			text: this.pathsOnly ? '' : this.text,
			currentHash: this.getCurrentHash(),
			visible: this.text !== '' && !this.pathsOnly,
			fuzzy: this.fuzzy
		};
	}

	/**
	 * Get the commit hash of the current find match.
	 * @returns The commit hash, or NULL if no commit is currently matched.
	 */
	public getCurrentHash() {
		return this.position > -1 ? this.matches[this.position].hash : null;
	}

	/**
	 * Restore the Find Widget to an existing state.
	 * @param state The previous Find Widget state.
	 */
	public restoreState(state: FindWidgetState) {
		this.fuzzy = state.fuzzy ?? true;
		if (!state.visible || state.text === '') return;
		this.text = state.text;
		this.inputElem.value = state.text;
		this.findMatches(state.currentHash, false);
	}

	/**
	 * Is text being found in the loaded commits.
	 * @returns TRUE => The omnibox has text to find, FALSE => It doesn't.
	 */
	public isVisible() {
		return this.text !== '' && !this.pathsOnly;
	}


	/* Input */

	private onInput() {
		this.setText(this.inputElem.value);
		this.openList();
	}

	private setText(text: string) {
		this.text = text;
		this.activeRowChosen = false;
		this.searchGeneration++;
		this.searchAbort?.abort();
		this.clearMatches();
		this.matches = [];
		this.matchCache = null;
		this.activeCache = null;
		this.position = -1;
		this.error = null;
		this.searching = text !== '' && !this.pathsOnly;
		this.renderFindState();
		if (this.inputTimeout !== null) clearTimeout(this.inputTimeout);
		this.inputTimeout = null;
		if (this.searching) {
			// Wait for a pause in typing before searching the commits. Path suggestions update on every key.
			this.inputTimeout = setTimeout(() => {
				this.inputTimeout = null;
				this.findMatches(null, !prefersPath(this.text, this.getPathIndex(), this.view.getPathFilter() !== null));
			}, 150);
		} else {
			this.view.saveState();
		}
		this.renderList();
	}

	private clear() {
		this.inputElem.value = '';
		this.setText('');
		this.closeList();
	}

	private onKeydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		switch (e.key) {
			case 'ArrowDown':
			case 'ArrowUp':
				if (!this.listOpen) {
					if (this.text === '' && !this.pathsOnly) return;
					this.openList();
				} else {
					this.moveActiveRow(e.key === 'ArrowDown' ? 1 : -1);
				}
				handledEvent(e);
				break;
			case 'Enter':
				if (this.listOpen && this.activeRow > -1) {
					this.choose(this.activeRow);
				} else if (this.text !== '' && !this.pathsOnly) {
					this.closeList();
					if (e.shiftKey) this.prev(); else this.next();
				}
				handledEvent(e);
				break;
			case 'Escape':
				if (this.listOpen && this.text !== '') {
					this.closeList();
				} else if (this.text !== '') {
					this.clear();
				} else if (this.pathsOnly) {
					this.pathsOnly = false;
					this.closeList();
					this.renderPlaceholder();
				} else {
					this.closeList();
					this.view.focusView();
				}
				handledEvent(e);
				break;
			case 'Backspace':
				if (this.inputElem.value === '' && this.pathsOnly) {
					this.pathsOnly = false;
					this.renderPlaceholder();
					this.renderList();
					handledEvent(e);
				}
				break;
			case 'Tab':
				this.closeList();
				break;
		}
	}


	/* Suggestions */

	private requestPaths() {
		const repo = this.view.getCurrentRepository();
		if (repo === null) return;
		if (this.paths !== null && this.paths.repo === repo && Date.now() - this.paths.requestedAt < OMNIBOX_PATHS_MAX_AGE) return;
		this.paths = this.paths !== null && this.paths.repo === repo
			? { ...this.paths, requestedAt: Date.now() }
			: { repo: repo, files: [], historyOnly: [], index: null, requestedAt: Date.now() };
		sendMessage({ command: 'loadRepoPaths', repo: repo });
	}

	private getPathIndex() {
		return this.paths !== null && this.paths.repo === this.view.getCurrentRepository() ? this.paths.index : null;
	}

	private openList() {
		this.listOpen = true;
		this.renderList();
	}

	private closeList() {
		this.listOpen = false;
		this.listElem.hidden = true;
		this.inputElem.setAttribute('aria-expanded', 'false');
		this.inputElem.removeAttribute('aria-activedescendant');
	}

	private renderList() {
		if (!this.listOpen) return;
		const text = this.text.trim(), index = this.getPathIndex(), filter = this.view.getPathFilter();
		const rows: OmniboxRow[] = [];
		let html = '';
		const option = (row: OmniboxRow, content: string, meta: string) => {
			rows.push(row);
			const id = rows.length - 1;
			return '<div id="omniboxOption' + id + '" class="omniboxOption" role="option" aria-selected="false" data-row="' + id + '">' + content + (meta !== '' ? '<span class="omniboxMeta">' + meta + '</span>' : '') + '</div>';
		};

		// Paths to filter the graph to
		if (text !== '' || this.pathsOnly) {
			let pathsHtml = '';
			if (isPathPattern(text)) {
				pathsHtml += option({ kind: 'pattern', pattern: text }, '<span class="omniboxRowIcon">' + SVG_ICONS.filter + '</span><span class="omniboxLabel">Files matching <code>' + escapeHtml(text) + '</code></span>', '');
			} else if (index !== null && text !== '') {
				for (const suggestion of suggestPaths(index, text, OMNIBOX_PATH_ROWS)) {
					const entry = suggestion.entry;
					pathsHtml += option({ kind: 'path', path: entry.path, pathKind: entry.kind, historyOnly: entry.historyOnly, positions: suggestion.positions },
						'<span class="omniboxRowIcon">' + (entry.kind === 'folder' ? SVG_ICONS.closedFolder : entry.historyOnly ? SVG_ICONS.history : SVG_ICONS.file) + '</span>' + FindWidget.pathHtml(entry.path, suggestion.positions),
						entry.historyOnly ? 'Only in history' : '');
				}
			}
			// When finding, the group only appears with suggestions, or while files load for text that looks like a path
			if (pathsHtml !== '' || this.pathsOnly || (index === null && prefersPath(text, null, false))) {
				const note = pathsHtml !== '' ? '' : index === null ? 'Loading files…' : text === '' ? 'Type part of a file or folder name, or a pattern like *.css' : 'No matching files or folders';
				html += '<div class="omniboxGroup" role="group" aria-label="Filter the graph to a file or folder"><div class="omniboxGroupHeader" aria-hidden="true">Filter the graph to a file or folder</div>' + pathsHtml +
					(note !== '' ? '<div class="omniboxNote">' + escapeHtml(note) + '</div>' : '') + '</div>';
			}
		}

		// Loaded commits that match
		let commitRows = 0;
		if (text !== '' && !this.pathsOnly) {
			let commitsHtml = '', status: string;
			if (this.error !== null) {
				status = '';
				commitsHtml = '<div class="omniboxNote omniboxError">' + escapeHtml(this.error) + '</div>';
			} else if (this.searching) {
				status = 'Searching…';
			} else {
				status = this.matches.length === 1 ? '1 match' : this.matches.length + ' matches';
				const mode = this.getMode(), commits = this.view.getSearchCommits();
				const lookup = new Map<string, GG.GitCommit>();
				for (const commit of commits) lookup.set(commit.hash, commit);
				for (const match of this.matches.slice(0, OMNIBOX_COMMIT_ROWS)) {
					const commit = lookup.get(match.hash);
					if (!commit) continue;
					let positions: Set<number>;
					try { positions = searchText(commit.message, this.text, mode, workspaceState.findIsCaseSensitive); } catch (_) { positions = new Set(); }
					commitsHtml += option({ kind: 'commit', hash: commit.hash }, '<span class="omniboxRowIcon">' + SVG_ICONS.commit + '</span><span class="omniboxLabel">' + FindWidget.highlightHtml(commit.message, positions) + '</span>', escapeHtml(abbrevCommit(commit.hash)));
					commitRows++;
				}
				if (this.matches.length === 0) commitsHtml = '<div class="omniboxNote">No loaded commits match</div>';
			}
			html += '<div class="omniboxGroup" role="group" aria-label="Find in loaded commits"><div class="omniboxGroupHeader" aria-hidden="true">' + (filter !== null ? 'Find in the filtered commits' : 'Find in loaded commits') + '<span class="omniboxGroupStatus">' + escapeHtml(status) + '</span></div>' + commitsHtml + '</div>';
			html += '<div class="omniboxGroup omniboxSearchAll">' + option({ kind: 'searchAll' }, '<span class="omniboxRowIcon">' + SVG_ICONS.search + '</span><span class="omniboxLabel">Search all history for “' + escapeHtml(text) + '”</span>', '') + '</div>';
			html += '<div class="omniboxOptions" aria-label="Find options">' +
				FindWidget.toggleHtml('case', 'Aa', 'Match case', workspaceState.findIsCaseSensitive) +
				FindWidget.toggleHtml('regex', '.*', 'Use regular expression', workspaceState.findIsRegex) +
				FindWidget.toggleHtml('fuzzy', 'Fuzzy', 'fzf fuzzy ranking and extended query syntax', this.fuzzy && !workspaceState.findIsRegex) +
				FindWidget.toggleHtml('details', SVG_ICONS.cdv, 'Open the details of the current match', workspaceState.findOpenCommitDetailsView) +
				'</div>';
		}

		this.rows = rows;
		if (html === '') {
			this.listElem.hidden = true;
			this.inputElem.setAttribute('aria-expanded', 'false');
			return;
		}
		this.listElem.innerHTML = html;
		this.listElem.hidden = false;
		this.inputElem.setAttribute('aria-expanded', 'true');
		this.positionList();

		if (!this.activeRowChosen) {
			this.activeRow = this.getDefaultRow(text, index, filter !== null, commitRows);
		} else if (this.activeRow >= rows.length) {
			this.activeRow = rows.length - 1;
		}
		this.setActiveRow(this.activeRow);
	}

	/**
	 * The row Enter picks before the user moves through the list. Text that looks like a path picks the first path, so Enter
	 * filters the graph. Otherwise the first matching commit is picked, or "Search all history" when nothing loaded matches.
	 */
	private getDefaultRow(text: string, index: PathIndex | null, filterActive: boolean, commitRows: number) {
		const firstOf = (kind: OmniboxRow['kind']) => this.rows.findIndex((row) => row.kind === kind || (kind === 'path' && row.kind === 'pattern'));
		if (this.pathsOnly || prefersPath(text, index, filterActive)) {
			const path = firstOf('path');
			if (path > -1) return path;
		}
		if (commitRows > 0) return firstOf('commit');
		if (this.searching) return -1;
		return firstOf('searchAll');
	}

	private moveActiveRow(delta: number) {
		if (this.rows.length === 0) return;
		this.activeRowChosen = true;
		let row = this.activeRow + delta;
		if (row < -1) row = this.rows.length - 1;
		else if (row >= this.rows.length) row = -1;
		this.setActiveRow(row);
	}

	private setActiveRow(row: number) {
		this.activeRow = row;
		const options = this.listElem.querySelectorAll<HTMLElement>('.omniboxOption');
		options.forEach((option, i) => {
			const active = i === row;
			alterClass(option, CLASS_ACTIVE, active);
			option.setAttribute('aria-selected', active ? 'true' : 'false');
			// Scroll only the list: scrollIntoView would also scroll the graph
			if (active && option.offsetTop < this.listElem.scrollTop) {
				this.listElem.scrollTop = option.offsetTop;
			} else if (active && option.offsetTop + option.offsetHeight > this.listElem.scrollTop + this.listElem.clientHeight) {
				this.listElem.scrollTop = option.offsetTop + option.offsetHeight - this.listElem.clientHeight;
			}
		});
		if (row > -1) {
			this.inputElem.setAttribute('aria-activedescendant', 'omniboxOption' + row);
		} else {
			this.inputElem.removeAttribute('aria-activedescendant');
		}
	}

	private positionList() {
		// The list is wider than a narrow field. Keep it inside the view, aligned to whichever edge of the field has room.
		const box = this.boxElem.getBoundingClientRect(), width = Math.min(Math.max(box.width, 420), window.innerWidth - 16);
		const left = Math.max(8 - box.left, Math.min(0, window.innerWidth - 8 - box.left - width));
		this.listElem.style.width = width + 'px';
		this.listElem.style.left = left + 'px';
	}

	private choose(index: number) {
		const row = this.rows[index];
		if (!row) return;
		switch (row.kind) {
			case 'path':
				this.applyPathFilter({ path: row.path, kind: row.pathKind, follow: false });
				break;
			case 'pattern':
				this.applyPathFilter({ path: row.pattern, kind: 'pattern', follow: false });
				break;
			case 'commit': {
				this.closeList();
				const position = this.matches.findIndex((match) => match.hash === row.hash);
				if (position > -1) {
					this.updatePosition(position, true);
					this.openCommitDetailsViewForCurrentMatchIfEnabled();
				}
				break;
			}
			case 'searchAll':
				this.closeList();
				this.view.searchAllHistory(this.text.trim());
				break;
		}
	}

	private applyPathFilter(filter: GG.GitPathFilter) {
		this.pathsOnly = false;
		this.inputElem.value = '';
		this.setText('');
		this.closeList();
		this.view.setPathFilter(filter);
		this.renderPlaceholder();
	}

	private toggleOption(name: string) {
		switch (name) {
			case 'case':
				updateWorkspaceViewState('findIsCaseSensitive', !workspaceState.findIsCaseSensitive);
				break;
			case 'regex':
				updateWorkspaceViewState('findIsRegex', !workspaceState.findIsRegex);
				break;
			case 'fuzzy':
				if (workspaceState.findIsRegex) updateWorkspaceViewState('findIsRegex', false);
				this.fuzzy = workspaceState.findIsRegex ? true : !this.fuzzy;
				break;
			case 'details':
				updateWorkspaceViewState('findOpenCommitDetailsView', !workspaceState.findOpenCommitDetailsView);
				this.openCommitDetailsViewForCurrentMatchIfEnabled();
				break;
		}
		if (name !== 'details' && this.text !== '') {
			this.setText(this.text);
		} else {
			this.renderList();
		}
	}

	private static toggleHtml(name: string, label: string, title: string, pressed: boolean) {
		return '<button type="button" class="omniboxToggle" data-option="' + name + '" title="' + escapeHtml(title) + '" aria-label="' + escapeHtml(title) + '" aria-pressed="' + pressed + '">' + label + '</button>';
	}

	private static pathHtml(path: string, positions: Set<number>) {
		const parts = splitPath(path), split = parts.dir.length;
		const shift = (from: number) => new Set([...positions].filter((i) => i >= from).map((i) => i - from));
		return '<span class="omniboxPath"><span class="omniboxPathDir"><bdi>' + FindWidget.highlightHtml(parts.dir, positions) + '</bdi></span><span class="omniboxPathBase">' + FindWidget.highlightHtml(parts.base, shift(split)) + '</span></span>';
	}

	private static highlightHtml(text: string, positions: Set<number>) {
		let html = '';
		for (let i = 0; i < text.length;) {
			const start = i, matched = positions.has(i++);
			while (i < text.length && positions.has(i) === matched) i++;
			html += matched ? '<mark>' + escapeHtml(text.slice(start, i)) + '</mark>' : escapeHtml(text.slice(start, i));
		}
		return html;
	}


	/* Matching */

	private getMode() {
		return workspaceState.findIsRegex ? 'regex' : this.fuzzy ? 'fuzzy' : 'exact';
	}

	/**
	 * Find all matches based on the user's criteria.
	 * @param goToCommitHash If this commit hash matches the criteria, directly go to this commit instead of starting at the first match.
	 * @param scrollToCommit Should the resultant find match be scrolled to (so it's visible in the view).
	 */
	private async findMatches(goToCommitHash: string | null, scrollToCommit: boolean) {
		const generation = ++this.searchGeneration;
		let persist = scrollToCommit;
		const mode = this.getMode();
		const commits = this.view.getSearchCommits(), visibility = this.view.getColumnVisibility();
		const key = JSON.stringify([this.text, mode, workspaceState.findIsCaseSensitive, visibility]);
		this.searching = true;
		try {
			if (this.text === '') return;
			if (!this.matchCache || this.matchCache.commits !== commits || this.matchCache.key !== key) {
				const indexKey = JSON.stringify(visibility);
				if (!this.searchIndex || this.searchIndex.commits !== commits || this.searchIndex.key !== indexKey) this.searchIndex = { commits, key: indexKey, index: new HistorySearch(commits.filter(commit => commit.hash !== UNCOMMITTED), commit => [commit.message, ...commit.heads, ...commit.remotes.map(ref => ref.name), ...commit.tags.map(ref => ref.name), commit.stash?.selector ?? '', visibility.author ? commit.author : '', visibility.commit ? commit.hash : '', visibility.date ? formatShortDate(commit.date).formatted : ''].join(' · ')) };
				this.searchAbort?.abort(); this.searchAbort = new AbortController();
				const search = this.searchIndex.index;
				this.matchCache = { commits, key, promise: search.findAsync(this.text, mode, workspaceState.findIsCaseSensitive, Infinity, this.searchAbort.signal).then(hits => hits.map(hit => hit.item.hash)) };
			}
			const cache = this.matchCache, hashes = await cache.promise;
			if (generation !== this.searchGeneration || this.text === '') return;
			this.clearMatches(); this.position = -1;
			persist = persist || this.activeCache !== cache;
			if (this.activeCache !== cache) { this.matches = hashes.map(hash => ({ hash, elem: null })); this.byHash = new Map(this.matches.map(match => [match.hash, match])); this.activeCache = cache; }
			this.error = null;
			const visibleRows = new Map([...getCommitElems()].map(elem => [this.view.getCommits()[Number(elem.dataset.id)].hash, elem]));
			for (const match of this.visibleMatches) match.elem = null;
			this.visibleMatches = [];
			for (const [hash, row] of visibleRows) {
				const match = this.byHash.get(hash); if (!match) continue;
				match.elem = row; this.visibleMatches.push(match);
				for (const textElem of getChildNodesWithTextContent(row)) {
					const text = textElem.textContent!, positions = searchText(text, this.text, mode, workspaceState.findIsCaseSensitive);
					if (!positions.size) continue;
					const fragment = document.createDocumentFragment();
					for (let i = 0; i < text.length;) {
						const matched = positions.has(i), start = i++;
						while (i < text.length && positions.has(i) === matched) i++;
						fragment.append(matched ? FindWidget.createMatchElem(text.slice(start, i)) : document.createTextNode(text.slice(start, i)));
					}
					textElem.parentNode!.replaceChild(fragment, textElem);
				}
			}
		} catch (error) {
			if (generation !== this.searchGeneration || this.text === '') return;
			this.matches = []; this.matchCache = null;
			this.error = error instanceof Error ? error.message : String(error);
		}
		this.searching = false;

		let newPos = -1;
		if (this.matches.length > 0) {
			newPos = 0;
			if (goToCommitHash !== null) {
				let pos = this.matches.findIndex(match => match.hash === goToCommitHash);
				if (pos > -1) newPos = pos;
			}
		}
		this.updatePosition(newPos, scrollToCommit, persist);
		if (scrollToCommit) this.openCommitDetailsViewForCurrentMatchIfEnabled();
		this.renderList();
	}

	/**
	 * Clear all of the highlighted find matches in the view.
	 */
	private clearMatches() {
		for (const row of getCommitElems()) row.classList.remove(CLASS_FIND_CURRENT_COMMIT);
		for (const elem of this.view.getTableElement().querySelectorAll('.' + CLASS_FIND_MATCH)) {
			const parent = elem.parentNode!;
			parent.replaceChild(document.createTextNode(elem.textContent!), elem); parent.normalize();
		}
	}

	/**
	 * Update the user's position in the set of find matches.
	 * @param position The new position index within the find matches.
	 * @param scrollToCommit After updating the user's position in the set of find matches, should the current match be scrolled to (so it's visible in the view).
	 */
	private updatePosition(position: number, scrollToCommit: boolean, persist = true) {
		if (this.position > -1) this.matches[this.position].elem?.classList.remove(CLASS_FIND_CURRENT_COMMIT);
		this.position = position;
		if (this.position > -1) {
			this.matches[this.position].elem?.classList.add(CLASS_FIND_CURRENT_COMMIT);
			if (scrollToCommit) this.view.scrollToCommit(this.matches[position].hash, false);
		}
		this.renderFindState();
		if (persist) this.view.saveState();
	}

	/**
	 * Show the position in the matches, and the previous, next and clear buttons, while the field has text to find.
	 */
	private renderFindState() {
		const finding = this.text !== '' && !this.pathsOnly;
		alterClass(this.boxElem, 'hasText', this.text !== '');
		alterClass(this.boxElem, 'finding', finding);
		if (this.error !== null) {
			this.boxElem.setAttribute(ATTR_ERROR, this.error);
		} else {
			this.boxElem.removeAttribute(ATTR_ERROR);
		}
		this.positionElem.textContent = !finding || this.searching ? '' : this.matches.length > 0 ? (this.position + 1) + ' of ' + this.matches.length : 'No results';
		this.prevElem.disabled = !finding || this.matches.length === 0;
		this.nextElem.disabled = !finding || this.matches.length === 0;
	}

	/**
	 * Move the user's position to the previous match in the set of find matches.
	 */
	private prev() {
		if (this.matches.length === 0) return;
		this.updatePosition(this.position > 0 ? this.position - 1 : this.matches.length - 1, true);
		this.openCommitDetailsViewForCurrentMatchIfEnabled();
	}

	/**
	 * Move the user's position to the next match in the set of find matches.
	 */
	private next() {
		if (this.matches.length === 0) return;
		this.updatePosition(this.position < this.matches.length - 1 ? this.position + 1 : 0, true);
		this.openCommitDetailsViewForCurrentMatchIfEnabled();
	}

	/**
	 * If the Find Widget is configured to open the Commit Details View for the current find match, load the Commit Details View accordingly.
	 */
	private openCommitDetailsViewForCurrentMatchIfEnabled() {
		if (workspaceState.findOpenCommitDetailsView) {
			const commitHash = this.getCurrentHash();
			if (commitHash !== null && !this.view.isCdvOpen(commitHash, null)) {
				const commitElem = this.view.ensureCommitElement(commitHash);
				if (commitElem !== null) {
					this.view.loadCommitDetails(commitElem);
				}
			}
		}
	}

	/**
	 * Create a find match element containing the specified text.
	 * @param text The text content of the find match.
	 * @returns The HTML element for the find match.
	 */
	private static createMatchElem(text: string) {
		const span = document.createElement('span');
		span.className = CLASS_FIND_MATCH;
		span.textContent = text;
		return span;
	}
}
