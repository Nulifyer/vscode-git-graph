import { CompareEditorOptions, CompareEntry, CompareFileContent, CompareInitialState, CompareLine, CompareMode, CompareOptions, ComparePaths, CompareRefs, CompareRequest, CompareResponse, CompareResult, CompareSyntax, CompareTreeFolder, CompareTreeRow, ParsedCompareDiff, SYNTAX_BOLD, SYNTAX_BRACKET_LEVELS, SYNTAX_ITALIC, SYNTAX_STRIKETHROUGH, SYNTAX_UNDERLINE, SYNTAX_UNEXPECTED_BRACKET, buildCompareTree, compareEditorOptions, compareEntryFor, compareOptions, compareTreeToggles, describePendingSide, flattenCompareTree, parseUnifiedDiff, syntaxSegments, unpackSyntaxStyle } from '../../src/utils/compareModel';

declare const compareInitialState: CompareInitialState;

interface CompareApi {
	postMessage: (message: CompareRequest) => void;
	getState: () => Persisted | null;
	setState: (state: Persisted) => void;
}

interface Persisted {
	readonly left: string;
	readonly right: string;
	readonly mode: CompareMode;
	readonly showAll: boolean;
	readonly ignoreWhitespace: boolean;
	readonly selected: string | null;
	readonly split: number;
}

type Side = 'left' | 'right';

interface FileView {
	readonly path: string;
	readonly entry: CompareEntry | null;
	readonly from: string | null;
	readonly to: string | null;
	content: CompareFileContent | null;
	parsed: ParsedCompareDiff | null;
	/** Syntax colours, which arrive after the text. */
	syntax: CompareSyntax | null;
	loading: boolean;
	error: string | null;
	requestId: number;
	block: number;
	maxChars: number;
	/** The highest line number on either side, which sets the width of the line numbers. */
	maxLine: number;
	/** Scroll to the current change once the content arrives. */
	reveal: boolean;
	/** Start at the file's last change, when stepping backwards into it. */
	revealLast: boolean;
	/** Lines over the editor's length limit that the reader chose to see whole, by side and line number. */
	whole: Set<string>;
}

interface Notice {
	readonly message: string;
	/** What the notice offers: compare again, or choose that side again. */
	readonly action: 'retry' | Side | null;
}

interface Picker {
	readonly side: Side;
	query: string;
	active: number;
	/** The person moved through the list, so their place is kept when the list is filled in. */
	moved: boolean;
	list: CompareOptions;
}

const api = (acquireVsCodeApi as unknown as () => CompareApi)();
/** As VS Code tells, from where its window runs: on macOS the editor's default font size and line height differ. */
const MAC = navigator.userAgent.includes('Macintosh');
/** The editor shows at least this many digits' room for line numbers, as `editor.lineNumbersMinChars` defaults to. */
const LINE_NUMBER_DIGITS = 5;
/** Space after the line numbers, in pixels. */
const LINE_NUMBER_GAP = 12;
const ROW = 22, HEADS = 35, PICKER_GROUP_LIMIT = 40, CODE_BUFFER = 30, CODE_KEEP = 4000;

const ICONS: { [name: string]: string } = {
	branch: '<circle cx="5" cy="3.75" r="1.5"/><circle cx="5" cy="12.25" r="1.5"/><circle cx="11" cy="5.5" r="1.5"/><path d="M5 5.25v5.5"/><path d="M11 7c0 2.5-2 3-6 3.75"/>',
	remote: '<path d="M4.5 12.5H4a3 3 0 0 1-.4-5.97A4.5 4.5 0 0 1 12.4 6.1 3.25 3.25 0 0 1 12 12.5h-.5"/><path d="M8 8.5v5M6 11.5l2 2 2-2"/>',
	tag: '<path d="M2 2.5h5.5l6.5 6.5-5 5-6.5-6.5z"/><circle cx="5" cy="5.5" r="1"/>',
	commit: '<circle cx="8" cy="8" r="2.75"/><path d="M1.5 8h3.75M10.75 8h3.75"/>',
	head: '<circle cx="8" cy="8" r="2.75"/><path d="M1.5 8h3.75M10.75 8h3.75"/><circle class="f" cx="8" cy="8" r="1.1"/>',
	workingTree: '<path d="M3 2.5h6.5l3.5 3.5v7.5H3z"/><path d="M9.5 2.5V6H13"/><path d="M5.5 11.25 10 6.75l1.25 1.25-4.5 4.5H5.5z"/>',
	chev: '<path d="M4.5 6.5 8 10l3.5-3.5"/>',
	right: '<path d="M6 4l4 4-4 4"/>',
	down: '<path d="M4 6l4 4 4-4"/>',
	up: '<path d="M4 10l4-4 4 4"/>',
	swap: '<path d="M2 5.5h11M10.5 3 13 5.5 10.5 8"/><path d="M14 10.5H3M5.5 8 3 10.5 5.5 13"/>',
	file: '<path d="M4 1.75h5l3 3V14.25H4z"/><path d="M9 1.75v3h3"/>',
	folder: '<path d="M1.75 3.5h4.2l1.3 1.5h7v8.25H1.75z"/>',
	search: '<circle cx="6.75" cy="6.75" r="4.25"/><path d="m10 10 4.25 4.25"/>',
	refresh: '<path d="M13 8a5 5 0 1 1-1.46-3.54"/><path d="M12 1.75v3h-3"/>',
	open: '<path d="M9 2.5h4.5V7M13.5 2.5 8 8"/><path d="M12 9.5v4H2.5V4h4"/>',
	check: '<path d="m3.5 8.25 3 3 6-6.5"/>',
	alert: '<path d="M8 2 1.75 13.5h12.5z"/><path d="M8 6.5v3.25"/><circle class="f" cx="8" cy="11.5" r=".75"/>',
	close: '<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>',
	whitespace: '<path d="M8.75 13.5v-11M11.5 13.5v-11M13 2.5H6.75a3 3 0 0 0 0 6h2"/>',
	expandAll: '<path d="M5.5 2.5h7a1 1 0 0 1 1 1v7"/><rect x="2.5" y="5" width="8.5" height="8.5" rx="1"/><path d="M4.5 9.25h4.5M6.75 7v4.5"/>',
	collapseAll: '<path d="M5.5 2.5h7a1 1 0 0 1 1 1v7"/><rect x="2.5" y="5" width="8.5" height="8.5" rx="1"/><path d="M4.5 9.25h4.5"/>'
};

function icon(name: string, extra = '') {
	return '<svg class="i' + (extra ? ' ' + extra : '') + '" viewBox="0 0 16 16" aria-hidden="true">' + (ICONS[name] ?? '') + '</svg>';
}

function escapeHtml(text: string) {
	return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
}

function relativeDate(seconds: number) {
	const diff = Math.max(0, Date.now() / 1000 - seconds), units: [number, string][] = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
	for (const [size, unit] of units) {
		const n = Math.floor(diff / size);
		if (n >= 1) return n + ' ' + unit + (n > 1 ? 's' : '') + ' ago';
	}
	return 'just now';
}

const STATUS_NAMES: { [status: string]: string } = { A: 'Added', M: 'Changed', D: 'Deleted', R: 'Renamed', U: 'Untracked' };
const GROUP_NAMES: { [group: string]: string } = { current: '', branch: 'Branches', remote: 'Remote branches', tag: 'Tags', commit: 'Recent commits', other: 'Revision' };

class CompareApp {
	private readonly root: HTMLElement;
	private left: string;
	private right: string;
	private mode: CompareMode;
	private showAll: boolean;
	private ignoreWhitespace: boolean;
	/** How the editor sets out the code shown: font size, line height, letter spacing and tab size. */
	private editor: CompareEditorOptions = compareEditorOptions({ fontSize: undefined, lineHeight: undefined, letterSpacing: undefined, tabSize: undefined, stopRenderingLineAfter: undefined }, MAC);
	private selected: string | null;
	private split: number;
	private query = '';
	private toggled = new Set<string>();

	private refs: CompareRefs | null = null;
	private refsError: string | null = null;
	private result: CompareResult | null = null;
	/** Every file on both sides, once "All files" has asked for them, and the comparison they belong to. */
	private paths: ComparePaths | null = null;
	private pathsFor = '';
	private pathsLoading = false;
	private tree: CompareTreeFolder | null = null;
	private rows: CompareTreeRow[] = [];
	private active = -1;
	private loading = false;
	private notice: Notice | null = null;
	private file: FileView | null = null;
	/** What the file pane's body currently shows, so the same file's text is updated in place. */
	private bodyKey = '';
	/** The code rows currently in the page, or null when they must all be drawn again. */
	private rendered: { first: number, last: number } | null = null;
	/** How far the text is scrolled sideways, so rows drawn later start in the same place. */
	private scrollX = 0;
	/** The changes the strip beside the text marks, so it is only redrawn for a different text. */
	private mapFor: ParsedCompareDiff | null = null;
	private codeObserver: ResizeObserver | null = null;
	/** The file rows currently in the page. */
	private treeDrawn: { first: number, last: number } | null = null;

	private nextRequest = 0;
	private compareRequest = 0;
	private refsRequest = 0;
	private pathsRequest = 0;
	private picker: Picker | null = null;
	private selectTimer: ReturnType<typeof setTimeout> | null = null;
	private refreshTimer: ReturnType<typeof setTimeout> | null = null;

	private readonly el: { [name: string]: HTMLElement } = {};

	constructor(initial: CompareInitialState) {
		this.root = document.getElementById('compare')!;
		const saved = api.getState();
		const fresh = !saved || saved.left !== initial.left || saved.right !== initial.right;
		this.left = initial.left;
		this.right = initial.right;
		this.mode = fresh ? initial.mode : saved!.mode;
		this.showAll = saved?.showAll ?? false;
		this.ignoreWhitespace = saved?.ignoreWhitespace ?? false;
		this.selected = fresh ? null : saved!.selected;
		this.split = saved?.split ?? 0.42;
		this.build();
		window.addEventListener('message', (event) => this.receive(event.data as CompareResponse));
		this.requestRefs();
		this.load();
		if (initial.pick !== null) this.openPicker(initial.pick);
	}

	/* Messaging */

	private receive(message: CompareResponse) {
		switch (message.command) {
			case 'refs':
				if (message.requestId !== this.refsRequest) return;
				this.refs = message.refs ?? this.refs;
				this.refsError = message.refs === null ? message.error ?? 'Git didn\'t list the branches and tags.' : null;
				this.renderHeader();
				if (this.picker !== null) this.renderPicker();
				break;
			case 'compare':
				if (message.requestId !== this.compareRequest) return;
				this.loading = false;
				if (message.error !== null || message.result === null) {
					this.compareFailed(message.error ?? 'Git didn\'t return a comparison.');
				} else {
					this.notice = null;
					this.result = message.result;
					this.mode = message.result.mode;
					if (this.pathsFor !== pathsKey(message.result)) {
						this.paths = null;
						this.pathsFor = '';
					}
					this.rebuildTree();
					this.chooseFile();
					if (this.showAll) this.requestPaths();
				}
				this.renderAll();
				break;
			case 'paths':
				if (message.requestId !== this.pathsRequest || this.result === null) return;
				this.pathsLoading = false;
				if (message.paths === null) {
					this.notice = { message: message.error ?? 'Git didn\'t list the files.', action: null };
				} else {
					this.paths = message.paths;
					this.pathsFor = pathsKey(this.result);
					this.rebuildTree();
				}
				this.renderHeader();
				this.renderTree();
				break;
			case 'file':
				if (this.file === null || message.requestId !== this.file.requestId) return;
				this.file.loading = false;
				this.file.error = message.error;
				if (message.editor !== null) this.setEditor(compareEditorOptions(message.editor, MAC));
				if (message.content !== null) this.setFileContent(message.content);
				else if (message.error !== null && this.file.content !== null) this.setNotice({ message: message.error, action: null });
				this.renderFile();
				if (this.file.reveal && this.file.parsed !== null && this.file.parsed.blocks.length > 0) {
					this.file.reveal = false;
					this.revealBlock();
				}
				break;
			case 'error':
				this.setNotice({ message: message.error, action: null });
				break;
			case 'set':
				this.left = message.left;
				this.right = message.right;
				this.selected = null;
				this.load();
				if (message.pick !== null) this.openPicker(message.pick);
				break;
			case 'syntax':
				if (this.file === null || message.requestId !== this.file.requestId) return;
				const previous = this.file.syntax, syntax = message.syntax;
				this.file.syntax = message.side === null || previous === null || syntax === null ? syntax : { colours: syntax.colours, left: message.side === 'left' ? syntax.left : previous.left, right: message.side === 'right' ? syntax.right : previous.right };
				if (syntax !== null) applySyntaxColours(syntax.colours);
				this.recolourCodeRows();
				break;
			case 'restyle':
				this.reloadFile();
				break;
			case 'refresh':
				if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
				this.refreshTimer = setTimeout(() => this.load(true), 400);
				break;
		}
	}

	private requestRefs() {
		this.refsRequest = ++this.nextRequest;
		this.refsError = null;
		api.postMessage({ command: 'refs', requestId: this.refsRequest });
	}

	private requestPaths() {
		if (this.result === null) return;
		this.pathsRequest = ++this.nextRequest;
		this.pathsLoading = true;
		api.postMessage({ command: 'paths', requestId: this.pathsRequest, from: this.result.from, to: this.result.to });
	}

	private load(keepFile = false) {
		this.compareRequest = ++this.nextRequest;
		this.loading = true;
		if (this.notice !== null && this.notice.action === 'retry') this.notice = null;
		if (!keepFile) this.file = null;
		this.save();
		this.renderAll();
		api.postMessage({ command: 'compare', requestId: this.compareRequest, left: this.left, right: this.right, mode: this.mode });
	}

	/**
	 * A side that Git can't resolve goes back to what it was, so the names always describe the files shown, and the
	 * notice offers that side's picker again.
	 */
	private compareFailed(error: string) {
		const result = this.result;
		if (result !== null && (result.left.rev !== this.left || result.right.rev !== this.right)) {
			const side: Side = result.left.rev !== this.left ? 'left' : 'right';
			this.left = result.left.rev;
			this.right = result.right.rev;
			this.mode = result.mode;
			this.save();
			this.notice = { message: error, action: side };
			this.refreshRows();
			this.chooseFile();
		} else {
			this.notice = { message: error, action: 'retry' };
		}
	}

	private save() {
		api.setState({ left: this.left, right: this.right, mode: this.mode, showAll: this.showAll, ignoreWhitespace: this.ignoreWhitespace, selected: this.selected, split: this.split });
	}

	/* Tree */

	private rebuildTree() {
		const result = this.result;
		this.tree = result === null ? null : buildCompareTree(result, this.paths);
		this.refreshRows();
	}

	private refreshRows() {
		if (this.tree === null) {
			this.rows = [];
			return;
		}
		const activePath = this.active >= 0 && this.active < this.rows.length ? this.rows[this.active].path : this.selected;
		this.rows = flattenCompareTree(this.tree, { showAll: this.showAll, toggled: this.toggled, query: this.query });
		this.active = activePath !== null ? this.rows.findIndex((row) => row.path === activePath) : -1;
		// A row hidden in a closed folder leaves its place with that folder
		if (this.active < 0 && activePath !== null) {
			for (let i = this.rows.length - 1; i >= 0; i--) {
				if (this.rows[i].kind === 'folder' && activePath.startsWith(this.rows[i].path)) {
					this.active = i;
					break;
				}
			}
		}
	}

	/** Keep the selected file if it is still listed, otherwise select the first change. */
	private chooseFile() {
		const keep = this.selected !== null ? this.rows.findIndex((row) => row.kind === 'file' && row.path === this.selected) : -1;
		const index = keep >= 0 ? keep : this.rows.findIndex((row) => row.kind === 'file' && row.entry !== null);
		if (index >= 0) {
			this.active = index;
			this.selectFile(this.rows[index], keep >= 0 && this.file !== null && this.file.path === this.rows[index].path);
		} else {
			this.selected = null;
			this.file = null;
		}
	}

	private selectFile(row: Pick<CompareTreeRow, 'kind' | 'path' | 'entry'>, reloadOnly = false, revealLast = false) {
		const result = this.result;
		if (result === null || row.kind !== 'file') return;
		// A file the arrow keys passed over a moment ago must not take the selection back
		if (this.selectTimer !== null) clearTimeout(this.selectTimer);
		this.selectTimer = null;
		this.selected = row.path;
		this.save();
		const previous = reloadOnly ? this.file : null;
		const file: FileView = {
			path: row.path, entry: row.entry, from: result.from, to: result.to,
			content: previous?.content ?? null, parsed: previous?.parsed ?? null, syntax: previous?.syntax ?? null,
			loading: true, error: null, requestId: ++this.nextRequest, block: previous?.block ?? 0, maxChars: previous?.maxChars ?? 0, maxLine: previous?.maxLine ?? 0, reveal: previous === null, revealLast, whole: previous?.whole ?? new Set()
		};
		this.file = file;
		const request = compareEntryFor(row.path, row.entry);
		api.postMessage({ command: 'file', requestId: file.requestId, from: result.from, to: result.to, oldPath: request.oldPath, newPath: request.newPath, status: request.status, ignoreWhitespace: this.ignoreWhitespace });
		this.renderFile();
		this.renderTree();
	}

	/** Set out code as the editor does for the file's language. */
	private setEditor(editor: CompareEditorOptions) {
		this.editor = editor;
		const style = document.documentElement.style;
		style.setProperty('--cmp-font-size', editor.fontSize + 'px');
		style.setProperty('--cmp-line', editor.lineHeight + 'px');
		style.setProperty('--cmp-letter-spacing', editor.letterSpacing + 'px');
		style.setProperty('--cmp-tab-size', String(editor.tabSize));
		// The font may have changed too, as its family and weight come from the editor's CSS variables
		charWidthCache = 0;
		this.rendered = null;
	}

	private setFileContent(content: CompareFileContent) {
		const file = this.file!;
		file.content = content;
		this.rendered = null;
		if (content.kind === 'diff' || content.kind === 'same') {
			file.parsed = parseUnifiedDiff(content.diff);
			if (file.revealLast) file.block = file.parsed.blocks.length - 1;
			file.block = Math.max(0, Math.min(file.block, file.parsed.blocks.length - 1));
			this.measure(file);
		} else {
			file.parsed = null;
		}
		file.revealLast = false;
	}

	/** Work out how wide the widest line is, and the highest line number. */
	private measure(file: FileView) {
		file.maxChars = 0;
		file.maxLine = 0;
		const tabSize = this.editor.tabSize;
		const shown = (line: CompareLine | null, kind: 'del' | 'add') => {
			if (line === null) return 0;
			const limit = this.lineLimit(file, line, kind);
			return limit < 0 || line.text.length <= limit ? expandedLength(line.text, tabSize) : expandedLength(line.text.substring(0, limit), tabSize) + moreLabel(line.text.length - limit).length + 2;
		};
		for (const row of file.parsed!.rows) {
			file.maxLine = Math.max(file.maxLine, row.left?.no ?? 0, row.right?.no ?? 0);
			file.maxChars = Math.max(file.maxChars, shown(row.left, 'del'), shown(row.right, 'add'));
		}
	}

	/* Rendering */

	private build() {
		this.root.innerHTML =
			'<header class="cmpBar">' +
				'<div class="seg" role="radiogroup" aria-label="Files to show" id="filterSeg"></div>' +
				'<label class="filterField">' + icon('search') + '<input id="fileFilter" type="text" placeholder="Filter files" aria-label="Filter files" autocomplete="off" spellcheck="false"></label>' +
				'<span class="tools">' +
					'<button type="button" class="ib" id="expandAll" aria-label="Expand all folders">' + icon('expandAll') + '</button>' +
					'<button type="button" class="ib" id="collapseAll" aria-label="Collapse all folders">' + icon('collapseAll') + '</button>' +
				'</span>' +
				'<div class="seg" role="radiogroup" aria-label="What to compare" id="modeSeg" hidden></div>' +
				'<span class="modeNote" id="modeNote" hidden></span>' +
				'<div class="spacer"></div><span class="summary" id="summary"></span>' +
				'<button type="button" class="ib" id="refreshBtn" title="Refresh" aria-label="Refresh">' + icon('refresh') + '</button>' +
			'</header>' +
			'<div class="progress" id="progress" hidden></div>' +
			'<div class="banner" id="banner" role="alert" hidden></div>' +
			'<div class="cmpMain" id="main">' +
				'<div class="treePane" id="treePane">' +
					'<div class="heads">' +
						'<button type="button" class="side" id="leftSide" aria-haspopup="listbox"></button>' +
						'<button type="button" class="ib" id="swapSides" title="Swap sides" aria-label="Swap sides">' + icon('swap') + '</button>' +
						'<button type="button" class="side" id="rightSide" aria-haspopup="listbox"></button>' +
					'</div>' +
					'<div class="tree" id="tree" role="tree" tabindex="0" aria-label="Files on both sides"><div class="treeSpacer" id="treeSpacer"></div></div>' +
					'<div class="treeEmpty" id="treeEmpty" hidden></div>' +
				'</div>' +
				'<div class="sash" id="sash" role="separator" aria-orientation="horizontal" aria-label="Resize file list" tabindex="0"></div>' +
				'<section class="filePane empty" id="filePane" aria-label="File comparison">' +
					'<div class="paneHead">' + icon('file') + '<span class="path" id="filePath"></span><span class="info" id="fileInfo"></span><div class="spacer"></div>' +
						'<span class="position" id="position" aria-live="polite"></span>' +
						'<button type="button" class="ib" id="prevBtn" aria-label="Previous change">' + icon('up') + '</button>' +
						'<button type="button" class="ib" id="nextBtn" aria-label="Next change">' + icon('down') + '</button>' +
						'<span class="rule"></span>' +
						'<button type="button" class="ib" id="whitespaceBtn" title="Ignore whitespace changes" aria-label="Ignore whitespace changes" aria-pressed="false">' + icon('whitespace') + '</button>' +
						'<button type="button" class="ib" id="openBtn" title="Open in the VS Code diff editor (Enter)" aria-label="Open in the VS Code diff editor">' + icon('open') + '</button>' +
					'</div>' +
					'<div class="fileBody" id="fileBody"></div>' +
				'</section>' +
			'</div>' +
			'<div class="pickerLayer" id="pickerLayer" hidden></div>';
		for (const id of ['filterSeg', 'fileFilter', 'expandAll', 'collapseAll', 'modeSeg', 'modeNote', 'summary', 'refreshBtn', 'progress', 'banner', 'main', 'treePane', 'leftSide', 'swapSides', 'rightSide', 'tree', 'treeSpacer', 'treeEmpty', 'sash', 'filePane', 'filePath', 'fileInfo', 'position', 'prevBtn', 'nextBtn', 'whitespaceBtn', 'openBtn', 'fileBody', 'pickerLayer']) {
			this.el[id] = document.getElementById(id)!;
		}

		this.el.leftSide.addEventListener('click', () => this.openPicker('left'));
		this.el.rightSide.addEventListener('click', () => this.openPicker('right'));
		this.el.swapSides.addEventListener('click', () => this.swap());
		this.el.refreshBtn.addEventListener('click', () => {
			this.requestRefs();
			this.load(true);
		});
		this.setupSegment(this.el.modeSeg, (value) => {
			if (value === this.mode) return;
			this.mode = value as CompareMode;
			this.load();
		});
		this.setupSegment(this.el.filterSeg, (value) => this.setShowAll(value === 'all'));
		const filter = this.el.fileFilter as HTMLInputElement;
		filter.addEventListener('input', () => this.setQuery(filter.value));
		filter.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && this.query !== '') {
				this.setQuery('');
				event.stopPropagation();
			} else if (event.key === 'ArrowDown') {
				this.el.tree.focus();
				event.preventDefault();
			}
		});
		this.el.expandAll.addEventListener('click', () => this.setAllFolders(true));
		this.el.collapseAll.addEventListener('click', () => this.setAllFolders(false));
		this.el.banner.addEventListener('click', (event) => {
			const act = (event.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act, notice = this.notice;
			if (!act || notice === null) return;
			this.setNotice(null);
			if (act === 'retry') this.load(true);
			else if (act === 'pick' && (notice.action === 'left' || notice.action === 'right')) this.openPicker(notice.action);
		});

		this.el.tree.addEventListener('scroll', () => this.renderTreeRows(false));
		this.el.tree.addEventListener('click', (event) => {
			const row = (event.target as Element).closest<HTMLElement>('.trow');
			if (row !== null) this.activate(parseInt(row.dataset.index!), true);
		});
		this.el.tree.addEventListener('dblclick', (event) => {
			const row = (event.target as Element).closest<HTMLElement>('.trow');
			if (row !== null && this.rows[parseInt(row.dataset.index!)]?.kind === 'file') this.openInDiffEditor();
		});
		this.el.tree.addEventListener('keydown', (event) => this.treeKey(event));
		this.el.treeEmpty.addEventListener('click', (event) => {
			const act = (event.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act;
			if (act === 'showAll') this.setShowAll(true);
			if (act === 'clearFilter') this.setQuery('');
		});

		this.el.prevBtn.addEventListener('click', () => this.step(-1));
		this.el.nextBtn.addEventListener('click', () => this.step(1));
		this.el.openBtn.addEventListener('click', () => this.openInDiffEditor());
		this.el.whitespaceBtn.addEventListener('click', () => {
			this.ignoreWhitespace = !this.ignoreWhitespace;
			this.save();
			this.reloadFile();
			this.renderFileHead();
		});
		this.el.fileBody.addEventListener('click', (event) => this.fileClick(event));
		window.addEventListener('keydown', (event) => {
			if (event.key === 'F7' && this.picker === null) {
				this.step(event.shiftKey ? -1 : 1);
				event.preventDefault();
			}
		});
		window.addEventListener('resize', () => this.layout());
		this.setupSash();
		this.el.pickerLayer.addEventListener('mousedown', (event) => {
			if (event.target === this.el.pickerLayer) this.closePicker(false);
		});
		this.layout();
	}

	/** One choice among a few: arrow keys move between the choices, and only the chosen one is a tab stop. */
	private setupSegment(group: HTMLElement, choose: (value: string) => void) {
		group.addEventListener('click', (event) => {
			const button = (event.target as Element).closest<HTMLButtonElement>('button[data-value]');
			if (button === null) return;
			const value = button.dataset.value!, focused = group.contains(document.activeElement);
			choose(value);
			// Choosing redraws the buttons; the chosen one keeps the focus
			if (focused) group.querySelector<HTMLButtonElement>('button[data-value="' + value + '"]')?.focus();
		});
		group.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
			const buttons = [...group.querySelectorAll<HTMLButtonElement>('button[data-value]')];
			const next = buttons[(buttons.findIndex((button) => button === document.activeElement) + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
			if (!next) return;
			next.focus();
			next.click();
			event.preventDefault();
		});
	}

	private segmentHtml(choices: { value: string, label: string, title?: string }[], current: string) {
		return choices.map((choice) => '<button type="button" role="radio" data-value="' + choice.value + '" aria-checked="' + (choice.value === current) + '" tabindex="' + (choice.value === current ? 0 : -1) + '"' + (choice.title ? ' title="' + escapeHtml(choice.title) + '"' : '') + '>' + choice.label + '</button>').join('');
	}

	/** Keep the two trees, the two texts and their headings on the same columns, whatever the scrollbar takes. */
	private layout() {
		const scrollbar = this.el.tree.offsetWidth - this.el.tree.clientWidth;
		this.root.style.setProperty('--sbw', scrollbar + 'px');
		this.root.style.setProperty('--reserve', Math.max(14, scrollbar) + 'px');
		this.fitTree();
		this.renderTreeRows(false);
	}

	private renderAll() {
		this.renderHeader();
		this.renderTree();
		this.renderFile();
	}

	private sideInfo(side: Side) {
		const rev = side === 'left' ? this.left : this.right;
		const resolved = this.result !== null ? this.result[side] : null;
		if (resolved !== null && resolved.rev === rev) return { label: resolved.label, kind: resolved.kind, subject: resolved.subject ?? '' };
		return { ...describePendingSide(rev, this.refs), subject: '' };
	}

	/** The commit the left column really shows when only the right side's own changes are compared. */
	private mergeBase() {
		const result = this.result;
		return result !== null && result.mode === 'since' && result.base !== null && result.from === result.base && result.left.rev === this.left ? result.base.substring(0, 8) : null;
	}

	private renderHeader() {
		const result = this.result, base = this.mergeBase();
		const left = this.sideInfo('left'), right = this.sideInfo('right');
		for (const side of ['left', 'right'] as const) {
			const info = side === 'left' ? left : right, button = this.el[side + 'Side'];
			const note = side === 'left' && base !== null ? 'shown at its merge base with ' + right.label + ', ' + base : info.subject;
			button.innerHTML = icon(info.kind) + '<span class="label">' + escapeHtml(info.label) + '</span><span class="sub">' + escapeHtml(note) + '</span>' + icon('chev');
			button.title = (side === 'left' ? 'Left side: ' : 'Right side: ') + info.label + (note ? ' — ' + note : '') + '. Click to change.';
			button.setAttribute('aria-label', (side === 'left' ? 'Left side: ' : 'Right side: ') + info.label + (side === 'left' && base !== null ? ', ' + note : '') + '. Change');
		}

		// The two ways of comparing only differ when the sides have diverged
		const live = result !== null && !result.modesEqual;
		this.el.modeSeg.hidden = !live;
		if (live) {
			this.el.modeSeg.innerHTML = this.segmentHtml([
				{ value: 'all', label: 'All differences', title: 'Everything that differs between ' + left.label + ' and ' + right.label + ' as they are now' },
				{ value: 'since', label: 'Changes on ' + escapeHtml(right.label), title: 'Only what ' + right.label + ' changed after it branched from ' + left.label + '. The left side shows their merge base' + (result.base !== null ? ', ' + result.base.substring(0, 8) : '') + '.' }
			], this.mode);
		}
		const unrelated = result !== null && result.base === null && result.left.hash !== null && result.right.hash !== null;
		this.el.modeNote.hidden = !unrelated;
		this.el.modeNote.textContent = unrelated ? 'No shared history' : '';
		this.el.modeNote.title = unrelated ? 'The two sides have no commit in common, so everything that differs is shown.' : '';

		const changed = result !== null ? result.entries.length : 0;
		this.el.filterSeg.innerHTML = this.segmentHtml([
			{ value: 'changes', label: 'Differences' + (result ? ' <span class="n">' + changed.toLocaleString() + '</span>' : '') },
			{ value: 'all', label: 'All files' + (result && this.paths !== null && this.tree !== null ? ' <span class="n">' + this.tree.total.toLocaleString() + '</span>' : '') }
		], this.showAll ? 'all' : 'changes');
		if (result !== null && changed > 0) {
			let additions = 0, deletions = 0;
			for (const entry of result.entries) {
				additions += entry.additions ?? 0;
				deletions += entry.deletions ?? 0;
			}
			this.el.summary.innerHTML = '<span class="add">+' + additions.toLocaleString() + '</span> <span class="del">−' + deletions.toLocaleString() + '</span><span class="words"> lines in ' + changed.toLocaleString() + (changed === 1 ? ' file' : ' files') + '</span>';
			this.el.summary.title = additions.toLocaleString() + ' lines added and ' + deletions.toLocaleString() + ' removed in ' + changed.toLocaleString() + (changed === 1 ? ' file' : ' files');
		} else {
			this.el.summary.textContent = '';
		}
		this.el.progress.hidden = !this.loading && !this.pathsLoading;
		this.root.classList.toggle('loading', this.loading);
		this.renderNotice();
	}

	private setNotice(notice: Notice | null) {
		this.notice = notice;
		this.renderNotice();
	}

	private renderNotice() {
		const notice = this.notice, banner = this.el.banner;
		if (notice === null) {
			banner.hidden = true;
			banner.innerHTML = '';
			return;
		}
		const action = notice.action === 'retry' ? '<button type="button" class="textBtn" data-act="retry">Retry</button>'
			: notice.action !== null ? '<button type="button" class="textBtn" data-act="pick">Choose another</button>' : '';
		banner.innerHTML = icon('alert') + '<span class="msg">' + escapeHtml(notice.message) + '</span>' + action + '<button type="button" class="ib sm" data-act="dismiss" title="Dismiss" aria-label="Dismiss">' + icon('close') + '</button>';
		banner.hidden = false;
	}

	private swap() {
		[this.left, this.right] = [this.right, this.left];
		this.load();
	}

	private setShowAll(showAll: boolean) {
		if (this.showAll === showAll) return;
		this.showAll = showAll;
		this.save();
		if (showAll && this.paths === null && !this.pathsLoading) this.requestPaths();
		this.refreshRows();
		this.renderAll();
	}

	private setQuery(query: string) {
		const input = this.el.fileFilter as HTMLInputElement;
		if (input.value !== query) input.value = query;
		this.query = query;
		this.refreshRows();
		this.renderAll();
	}

	private renderTree() {
		const result = this.result;
		this.el.treeSpacer.style.height = this.rows.length * ROW + 'px';
		let empty = '';
		if (result === null) {
			empty = this.loading ? 'Comparing…' : '';
		} else if (this.rows.length === 0) {
			const left = this.sideInfo('left').label, right = this.sideInfo('right').label;
			if (this.query !== '') {
				empty = '<p>No files match “' + escapeHtml(this.query) + '”.</p><button type="button" class="btn" data-act="clearFilter">Clear filter</button>';
			} else if (result.from === result.to) {
				empty = '<p>Both sides are the same ' + (result.to === null ? 'working tree' : 'commit') + '. Choose a different branch, tag or commit for one side.</p>';
			} else if (!this.showAll) {
				empty = '<p>' + (this.mergeBase() !== null ? '<b>' + escapeHtml(right) + '</b> has changed no files since it branched from <b>' + escapeHtml(left) + '</b>.' : '<b>' + escapeHtml(left) + '</b> and <b>' + escapeHtml(right) + '</b> have the same files.') + '</p><button type="button" class="btn" data-act="showAll">Show all files</button>';
			} else {
				empty = this.paths === null ? (this.pathsLoading ? 'Listing files…' : '') : '<p>Neither side has any files.</p>';
			}
		}
		this.el.treeEmpty.innerHTML = empty;
		this.el.treeEmpty.hidden = empty === '';
		this.renderFolderTools();
		this.fitTree();
		this.renderTreeRows();
	}

	/** The file list takes the room its rows need, up to the share of the view the splitter gives it. */
	private fitTree() {
		const most = Math.round(this.el.main.clientHeight * this.split);
		const wanted = this.el.treeEmpty.hidden ? HEADS + Math.max(2, this.rows.length) * ROW + 1 : HEADS + 132;
		this.el.treePane.style.flexBasis = Math.max(HEADS + ROW * 2, Math.min(most, wanted)) + 'px';
	}

	/** Draw the file rows in view. Scrolling only redraws them when other rows come into range. */
	private renderTreeRows(force = true) {
		const tree = this.el.tree, top = tree.scrollTop, height = tree.clientHeight;
		const first = Math.max(0, Math.floor(top / ROW) - 8), last = Math.min(this.rows.length, Math.ceil((top + height) / ROW) + 8);
		const drawn = this.treeDrawn;
		if (!force && drawn !== null && drawn.first === first && drawn.last === last) return;
		this.treeDrawn = { first, last };
		let html = '';
		for (let i = first; i < last; i++) html += this.treeRowHtml(this.rows[i], i);
		this.el.treeSpacer.innerHTML = html;
		tree.setAttribute('aria-activedescendant', this.active >= first && this.active < last ? 'trow-' + this.active : '');
	}

	/** What a row says to a screen reader: its name once, what happened to it, and which side has it. */
	private rowLabel(row: CompareTreeRow) {
		const only = row.leftName === null ? ', only on ' + this.sideInfo('right').label : row.rightName === null ? ', only on ' + this.sideInfo('left').label : '';
		if (row.kind === 'folder') return row.name + ', folder, ' + (row.changed > 0 ? row.changed + ' changed' : row.total + ' identical') + only;
		const entry = row.entry;
		if (entry === null) return row.name + ', identical';
		return row.name + ', ' + STATUS_NAMES[entry.status].toLowerCase() + (entry.status === 'R' ? ' from ' + entry.oldPath : '') + only +
			(entry.additions !== null ? ', ' + entry.additions + ' added, ' + entry.deletions + ' removed' : entry.status === 'U' ? '' : ', binary');
	}

	private treeRowHtml(row: CompareTreeRow, index: number) {
		const status = row.entry?.status ?? '';
		const selected = row.kind === 'file' && row.path === this.selected;
		const cell = (name: string | null, side: Side) => {
			if (name === null) return '<div class="cell gap"></div>';
			const chevron = row.kind === 'folder' ? '<span class="chev">' + icon(row.expanded ? 'down' : 'right') + '</span>' : '<span class="chev"></span>';
			let trailing = '';
			if (row.kind === 'folder' && side === 'right') trailing = '<span class="count">' + (row.changed > 0 ? row.changed + ' changed' : row.total + ' identical') + '</span>';
			if (row.kind === 'file' && side === 'right' && row.entry !== null) {
				trailing = row.entry.additions === null ? (row.entry.status === 'U' ? '' : '<span class="count">binary</span>') : '<span class="lines"><span class="add">+' + row.entry.additions + '</span> <span class="del">−' + row.entry.deletions + '</span></span>';
			}
			const cls = row.kind === 'folder' ? 'folder' : status ? 'st-' + status : 'same';
			return '<div class="cell ' + cls + '" style="--d:' + row.depth + '">' + chevron + icon(row.kind === 'folder' ? 'folder' : 'file') + '<span class="name">' + escapeHtml(name) + '</span>' + trailing + '</div>';
		};
		const title = row.kind === 'file' ? row.path + (row.entry !== null ? ' — ' + STATUS_NAMES[row.entry.status] + (row.entry.status === 'R' ? ' from ' + row.entry.oldPath : '') : ' — identical') : row.path;
		return '<div class="trow' + (index === this.active ? ' active' : '') + '" id="trow-' + index + '" role="treeitem" data-index="' + index + '" aria-level="' + (row.depth + 1) + '" aria-setsize="' + this.rows.length + '" aria-posinset="' + (index + 1) + '"' +
			(row.kind === 'folder' ? ' aria-expanded="' + row.expanded + '"' : ' aria-selected="' + selected + '"') +
			' aria-label="' + escapeHtml(this.rowLabel(row)) + '" style="top:' + index * ROW + 'px" title="' + escapeHtml(title) + '">' +
			cell(row.leftName, 'left') + '<div class="mid st-' + status + '" aria-hidden="true">' + status + '</div>' + cell(row.rightName, 'right') + '</div>';
	}

	private activate(index: number, fromClick: boolean) {
		const row = this.rows[index];
		if (!row) return;
		this.active = index;
		if (row.kind === 'folder') {
			if (fromClick) this.toggleFolder(row);
			else this.renderTreeRows();
		} else if (fromClick) {
			this.selectFile(row);
		} else {
			// Selection follows the keyboard; wait a moment so holding an arrow key doesn't load every file
			this.renderTreeRows();
			if (this.selectTimer !== null) clearTimeout(this.selectTimer);
			this.selectTimer = setTimeout(() => this.selectFile(row), 90);
		}
		this.revealActive();
	}

	/** Open or close every folder. A filter opens every folder it matches inside, so the buttons wait until it is cleared. */
	private setAllFolders(expanded: boolean) {
		if (this.tree === null || this.query !== '' || !this.rows.some((row) => row.kind === 'folder' && row.expanded !== expanded)) return;
		this.toggled = compareTreeToggles(this.tree, expanded);
		this.refreshRows();
		this.renderTree();
		if (this.active >= 0) this.revealActive();
	}

	private renderFolderTools() {
		const filtering = this.query !== '';
		for (const [button, expanded, name] of [[this.el.expandAll, true, 'Expand'], [this.el.collapseAll, false, 'Collapse']] as const) {
			const possible = !filtering && this.rows.some((row) => row.kind === 'folder' && row.expanded !== expanded);
			button.setAttribute('aria-disabled', String(!possible));
			button.title = name + ' all folders' + (filtering ? '. Clear the filter first: it opens every folder it matches inside.' : possible ? '' : '. They are all ' + (expanded ? 'expanded' : 'collapsed') + '.');
		}
	}

	private toggleFolder(row: CompareTreeRow) {
		if (this.toggled.has(row.path)) this.toggled.delete(row.path); else this.toggled.add(row.path);
		this.refreshRows();
		this.renderTree();
	}

	private revealActive() {
		const tree = this.el.tree, top = this.active * ROW;
		if (top < tree.scrollTop) tree.scrollTop = top;
		else if (top + ROW > tree.scrollTop + tree.clientHeight) tree.scrollTop = top + ROW - tree.clientHeight;
		this.renderTreeRows();
	}

	private treeKey(event: KeyboardEvent) {
		if (this.rows.length === 0) return;
		const row = this.rows[this.active];
		let next = this.active;
		switch (event.key) {
			case 'ArrowDown': next = Math.min(this.rows.length - 1, this.active + 1); break;
			case 'ArrowUp': next = Math.max(0, this.active - 1); break;
			case 'Home': next = 0; break;
			case 'End': next = this.rows.length - 1; break;
			case 'PageDown': next = Math.min(this.rows.length - 1, this.active + Math.floor(this.el.tree.clientHeight / ROW)); break;
			case 'PageUp': next = Math.max(0, this.active - Math.floor(this.el.tree.clientHeight / ROW)); break;
			case 'ArrowRight':
				if (row && row.kind === 'folder' && !row.expanded) this.toggleFolder(row);
				else next = Math.min(this.rows.length - 1, this.active + 1);
				break;
			case 'ArrowLeft':
				if (row && row.kind === 'folder' && row.expanded) {
					this.toggleFolder(row);
				} else if (row) {
					for (let i = this.active - 1; i >= 0; i--) {
						if (this.rows[i].kind === 'folder' && this.rows[i].depth < row.depth) {
							next = i;
							break;
						}
					}
				}
				break;
			case 'Enter':
			case ' ':
				if (row && row.kind === 'folder') this.toggleFolder(row);
				else if (row && event.key === 'Enter') this.openInDiffEditor();
				else if (row) this.selectFile(row);
				event.preventDefault();
				return;
			default:
				return;
		}
		event.preventDefault();
		if (next !== this.active || this.active < 0) this.activate(next < 0 ? 0 : next, false);
	}

	/* File pane */

	private renderFile() {
		const file = this.file, pane = this.el.filePane, body = this.el.fileBody;
		pane.classList.toggle('empty', file === null);
		if (file === null) {
			this.bodyKey = '';
			this.rendered = null;
			body.innerHTML = '<div class="fileEmpty">' + (this.result !== null && !this.loading && this.rows.length > 0 ? 'Select a file to see both versions.' : '') + '</div>';
			return;
		}
		this.renderFileHead();
		const content = file.content, base = file.path.substring(file.path.lastIndexOf('/') + 1);
		const kind = content === null ? (file.error !== null ? 'error' : 'loading') : content.kind === 'diff' || content.kind === 'same' ? 'code' : content.kind;
		const key = file.path + '\n' + kind;
		pane.classList.toggle('stale', file.loading && content !== null);
		if (kind === 'code') {
			// The same file keeps its text in place, so reloading it doesn't lose the scroll position
			if (key !== this.bodyKey) {
				body.innerHTML = '<div class="colHead"><div id="leftCol"></div><div></div><div id="rightCol"></div></div>' +
					'<div class="codeWrap"><div class="code" id="code" tabindex="0" data-sel="left"><div class="codeSpacer" id="codeSpacer"></div></div><div class="map" id="map" aria-hidden="true"></div></div>' +
					'<div class="hscroll" id="hscroll" tabindex="-1"><div id="hscrollInner"></div></div>';
				this.mapFor = null;
				this.wireCode();
			}
			this.bodyKey = key;
			const left = this.sideInfo('left'), right = this.sideInfo('right'), mergeBase = this.mergeBase();
			document.getElementById('leftCol')!.innerHTML = icon(mergeBase !== null ? 'commit' : left.kind) + '<span>' + escapeHtml(mergeBase !== null ? mergeBase + ', the merge base of ' + left.label + ' and ' + right.label : left.label) + '</span>';
			document.getElementById('rightCol')!.innerHTML = icon(right.kind) + '<span>' + escapeHtml(right.label) + '</span>';
			document.getElementById('code')!.setAttribute('aria-label', 'Both versions of ' + base);
			this.renderMap();
			this.measureCode();
			this.renderCodeRows();
			return;
		}
		this.bodyKey = key;
		this.rendered = null;
		if (kind === 'error') {
			body.innerHTML = '<div class="fileEmpty"><p class="err">' + icon('alert') + escapeHtml(file.error ?? '') + '</p><button type="button" class="btn" data-act="retryFile">Retry</button></div>';
		} else if (kind === 'loading') {
			body.innerHTML = '<div class="fileEmpty">Loading ' + escapeHtml(base) + '…</div>';
		} else if (content !== null && content.kind === 'binary') {
			const entry = file.entry, lone = entry !== null && entry.status !== 'M' && entry.status !== 'R';
			body.innerHTML = '<div class="fileEmpty"><p>Binary file. ' + (entry === null ? 'Both sides hold the same content.' : lone ? 'It is on one side only, and has no text to show.' : 'The two versions differ, but there is no text to compare.') + '</p><button type="button" class="btn" data-act="openDiff">Open in VS Code</button></div>';
		} else if (content !== null && content.kind === 'tooLarge') {
			body.innerHTML = '<div class="fileEmpty"><p>This diff is ' + (content.bytes / 1048576).toFixed(1) + ' MB, too large to show here.</p><button type="button" class="btn" data-act="openDiff">Open in the VS Code diff editor</button></div>';
		} else if (content !== null && content.kind === 'folder') {
			body.innerHTML = '<div class="fileEmpty"><p>This folder is a Git repository of its own, so its files aren\'t compared here.</p></div>';
		} else if (content !== null && content.kind === 'modeOnly') {
			body.innerHTML = '<div class="fileEmpty"><p>' + escapeHtml(content.detail) + ' The contents are the same.</p></div>';
		} else {
			body.innerHTML = '<div class="fileEmpty"><p>Both sides are the working tree, so this file is the same on both.</p></div>';
		}
	}

	/** The path, what happened to the file, and where the reader is among its changes. Its buttons are never rebuilt, so they keep the keyboard focus. */
	private renderFileHead() {
		const file = this.file;
		if (file === null) return;
		const entry = file.entry, slash = file.path.lastIndexOf('/');
		this.el.filePath.innerHTML = '<span class="dir">' + escapeHtml(file.path.substring(0, slash + 1)) + '</span><b>' + escapeHtml(file.path.substring(slash + 1)) + '</b>';
		this.el.filePath.title = file.path;
		let info = '';
		if (entry !== null) {
			info += '<span class="status st-' + entry.status + '" title="' + STATUS_NAMES[entry.status] + '">' + entry.status + '</span>';
			if (entry.additions !== null) info += '<span class="lines"><span class="add">+' + entry.additions + '</span> <span class="del">−' + entry.deletions + '</span></span>';
			if (entry.status === 'R') info += '<span class="renamed" title="' + escapeHtml(entry.oldPath) + '">from ' + escapeHtml(entry.oldPath) + '</span>';
		}
		if (file.content !== null && file.content.kind === 'same') {
			info += '<span class="renamed">' + (file.content.reason === 'renamed' ? 'Renamed, content unchanged' : file.content.reason === 'whitespace' ? 'Only whitespace differs' : 'Identical') + '</span>';
		}
		this.el.fileInfo.innerHTML = info;
		this.el.whitespaceBtn.setAttribute('aria-pressed', String(this.ignoreWhitespace));
		const blocks = file.parsed?.blocks.length ?? 0;
		this.el.position.innerHTML = blocks > 0 ? '<span class="words">Change </span>' + (file.block + 1) + ' of ' + blocks : '';
		for (const [button, direction, name, keys] of [[this.el.prevBtn, -1, 'Previous', 'Shift+F7'], [this.el.nextBtn, 1, 'Next', 'F7']] as const) {
			const possible = this.canStep(direction);
			button.setAttribute('aria-disabled', String(!possible));
			button.title = name + ' change (' + keys + ')' + (possible ? '. Continues into the ' + name.toLowerCase() + ' changed file.' : '. There are no more changes this way.');
		}
	}

	private wireCode() {
		const code = document.getElementById('code')!, hscroll = document.getElementById('hscroll')!, map = document.getElementById('map')!;
		this.rendered = null;
		this.scrollX = 0;
		code.addEventListener('scroll', () => this.renderCodeRows());
		code.addEventListener('wheel', (event) => {
			if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
				hscroll.scrollLeft += event.deltaX || event.deltaY;
				event.preventDefault();
			}
		}, { passive: false });
		code.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
			hscroll.scrollLeft += event.key === 'ArrowLeft' ? -40 : 40;
			event.preventDefault();
		});
		// Text is selected on one side at a time, so a copy never mixes the two versions
		code.addEventListener('mousedown', (event) => {
			const line = (event.target as Element).closest('.ln');
			if (line !== null) code.dataset.sel = line.previousElementSibling === null ? 'left' : 'right';
		});
		hscroll.addEventListener('scroll', () => this.scrollCodeX(hscroll.scrollLeft));
		const jump = (event: PointerEvent) => {
			const rect = map.getBoundingClientRect();
			code.scrollTop = (event.clientY - rect.top) / rect.height * code.scrollHeight - code.clientHeight / 2;
		};
		map.addEventListener('pointerdown', (event) => {
			map.setPointerCapture(event.pointerId);
			jump(event);
		});
		map.addEventListener('pointermove', (event) => {
			if (map.hasPointerCapture(event.pointerId)) jump(event);
		});
		// A change of size, from the window, the splitter or the sideways scrollbar, draws the rows that come into view
		// Only a change of width can change the sideways scroll, and only a change of height the rows in view
		let width = -1, height = -1;
		this.codeObserver?.disconnect();
		this.codeObserver = new ResizeObserver((entries) => {
			const size = entries[entries.length - 1].contentRect;
			if (size.width !== width) this.measureCode();
			if (size.height !== height) this.renderCodeRows();
			width = size.width;
			height = size.height;
		});
		this.codeObserver.observe(code);
	}

	private codeRowsHtml(file: FileView, first: number, last: number) {
		const parsed = file.parsed!, shift = this.scrollX === 0 ? '' : ' style="transform:' + textShift(this.scrollX) + '"';
		let html = '';
		for (let i = first; i < last; i++) {
			const row = parsed.rows[i], changed = row.block !== -1;
			const side = (line: typeof row.left, kind: 'del' | 'add') => {
				if (line === null) return '<div class="ln fill"><span class="no"></span><span class="tx"></span></div>';
				return '<div class="ln' + (changed ? ' ' + kind : '') + '"><span class="no">' + line.no + '</span><span class="tx"' + shift + '>' + this.textHtml(file, line, kind, changed) + '</span></div>';
			};
			html += '<div class="crow' + (changed && row.block === file.block ? ' cur' : '') + '" style="top:' + i * this.editor.lineHeight + 'px">' + side(row.left, 'del') + '<div class="gut"></div>' + side(row.right, 'add') + '</div>';
		}
		return html;
	}

	/**
	 * Draw the rows around the visible part of the text. Scrolling adds the rows that come into range and removes those
	 * that leave it, so it only builds new rows. While text is selected, rows are only added, so scrolling to extend a
	 * selection doesn't drop it. Every row is drawn again for new text or a new layout.
	 */
	private renderCodeRows() {
		const file = this.file, code = document.getElementById('code'), spacer = document.getElementById('codeSpacer');
		if (file === null || file.parsed === null || code === null || spacer === null) return;
		// Everything is read before anything is written, so the page is laid out once
		const top = code.scrollTop, height = code.clientHeight, total = file.parsed.rows.length, line = this.editor.lineHeight;
		const first = Math.max(0, Math.floor(top / line) - CODE_BUFFER), last = Math.min(total, Math.ceil((top + height) / line) + CODE_BUFFER);
		const drawn = this.rendered;
		if (drawn === null || first >= drawn.last || last <= drawn.first) {
			spacer.style.height = total * line + 'px';
			spacer.innerHTML = this.codeRowsHtml(file, first, last);
			this.rendered = { first, last };
		} else if (first !== drawn.first || last !== drawn.last) {
			const selection = window.getSelection();
			const selecting = selection !== null && !selection.isCollapsed && code.contains(selection.anchorNode);
			let from = drawn.first, to = drawn.last;
			if (first < from) {
				spacer.insertAdjacentHTML('afterbegin', this.codeRowsHtml(file, first, from));
				from = first;
			}
			if (last > to) {
				spacer.insertAdjacentHTML('beforeend', this.codeRowsHtml(file, to, last));
				to = last;
			}
			if (!selecting || to - from > CODE_KEEP) {
				for (; from < first; from++) spacer.firstElementChild!.remove();
				for (; to > last; to--) spacer.lastElementChild!.remove();
			}
			this.rendered = { first: from, last: to };
		}
		const view = document.querySelector<HTMLElement>('#map .view'), scrollHeight = total * line;
		if (view !== null && scrollHeight > 0) {
			view.hidden = scrollHeight <= height;
			view.style.top = top / scrollHeight * 100 + '%';
			view.style.height = Math.max(2, height / scrollHeight * 100) + '%';
		}
	}

	/** Colour the text of the rows drawn, when its colours arrive, keeping the rows themselves. */
	private recolourCodeRows() {
		const file = this.file, spacer = document.getElementById('codeSpacer'), drawn = this.rendered;
		if (file === null || file.parsed === null || spacer === null || drawn === null) return;
		for (let i = drawn.first; i < drawn.last; i++) {
			const row = file.parsed.rows[i], changed = row.block !== -1, element = spacer.children[i - drawn.first];
			if (row.left !== null) element.firstElementChild!.lastElementChild!.innerHTML = this.textHtml(file, row.left, 'del', changed);
			if (row.right !== null) element.lastElementChild!.lastElementChild!.innerHTML = this.textHtml(file, row.right, 'add', changed);
		}
	}

	/** How many characters of a line to draw, as the editor's `editor.stopRenderingLineAfter` has it, or -1 for all. */
	private lineLimit(file: FileView, line: CompareLine, kind: 'del' | 'add') {
		return file.whole.has(kind + line.no) ? -1 : this.editor.stopRenderingLineAfter;
	}

	/** One side's text for a row, in that side's syntax colours. A line over the editor's length limit is cut short. */
	private textHtml(file: FileView, line: CompareLine, kind: 'del' | 'add', changed: boolean) {
		const tokens = (kind === 'del' ? file.syntax?.left : file.syntax?.right)?.[line.no - 1] ?? null, limit = this.lineLimit(file, line, kind);
		if (limit < 0 || line.text.length <= limit) return lineHtml(line.text, changed ? line.range : null, tokens);
		return lineHtml(line.text.substring(0, limit), changed ? line.range : null, tokens) + '<span class="more" data-more="' + kind + line.no + '" title="Show the whole line">' + moreLabel(line.text.length - limit) + '</span>';
	}

	/** Fit the line numbers to their digits, and the sideways scroll to the longest line on either side. */
	private measureCode() {
		const file = this.file, code = document.getElementById('code'), inner = document.getElementById('hscrollInner'), hscroll = document.getElementById('hscroll');
		if (file === null || file.parsed === null || code === null || inner === null || hscroll === null) return;
		// Line numbers have room for their digits in the editor's font, as in the editor
		const charWidth = measureCharWidth(code), width = code.clientWidth, barWidth = hscroll.clientWidth;
		const numbers = Math.round(Math.max(LINE_NUMBER_DIGITS, String(file.maxLine).length) * charWidth) + LINE_NUMBER_GAP;
		const visible = (width - 30) / 2 - numbers, needed = file.maxChars * charWidth + 24, innerWidth = barWidth + Math.max(0, needed - visible) + 'px';
		// Writes that change nothing are skipped, as a new value for the numbers' width styles every row again
		if (code.style.getPropertyValue('--cmp-numbers') !== numbers + 'px') code.style.setProperty('--cmp-numbers', numbers + 'px');
		if (inner.style.width !== innerWidth) inner.style.width = innerWidth;
		if (hscroll.classList.contains('none') !== (needed <= visible)) hscroll.classList.toggle('none', needed <= visible);
	}

	/** Move the text of both sides sideways. Only the text moves, so nothing else is styled again. */
	private scrollCodeX(x: number) {
		if (x === this.scrollX) return;
		this.scrollX = x;
		const transform = textShift(x);
		for (const element of document.querySelectorAll<HTMLElement>('#codeSpacer .tx')) element.style.transform = transform;
	}

	/** Mark each change on the strip beside the text. */
	private renderMap() {
		const file = this.file, map = document.getElementById('map');
		if (file === null || file.parsed === null || map === null || this.mapFor === file.parsed) return;
		this.mapFor = file.parsed;
		const parsed = file.parsed, total = Math.max(1, parsed.rows.length);
		let html = '';
		parsed.blocks.forEach((block, index) => {
			let size = 0;
			for (let i = block.row; i < parsed.rows.length && parsed.rows[i].block === index; i++) size++;
			html += '<i class="' + block.kind + (index === file.block ? ' cur' : '') + '" style="top:' + (block.row / total * 100) + '%;height:max(3px,' + (size / total * 100) + '%)"></i>';
		});
		map.innerHTML = html + '<span class="view"></span>';
	}

	/** Mark the change the reader is on, between the two sides and on the strip beside the text. */
	private markCurrentBlock() {
		const file = this.file, spacer = document.getElementById('codeSpacer'), map = document.getElementById('map'), drawn = this.rendered;
		if (file === null || file.parsed === null || spacer === null || map === null) return;
		for (const element of spacer.querySelectorAll('.crow.cur')) element.classList.remove('cur');
		map.querySelector('i.cur')?.classList.remove('cur');
		map.children[file.block]?.classList.add('cur');
		if (drawn === null) return;
		const rows = file.parsed.rows;
		for (let i = Math.max(drawn.first, file.parsed.blocks[file.block].row); i < drawn.last && rows[i].block === file.block; i++) spacer.children[i - drawn.first].classList.add('cur');
	}

	private fileClick(event: MouseEvent) {
		const target = event.target as Element, file = this.file;
		const more = target.closest<HTMLElement>('[data-more]');
		if (more !== null && file !== null && file.parsed !== null) {
			// As in the editor, the rest of a long line shows when asked for
			file.whole.add(more.dataset.more!);
			this.measure(file);
			this.rendered = null;
			this.measureCode();
			this.renderCodeRows();
			return;
		}
		const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
		if (act === 'openDiff') this.openInDiffEditor();
		if (act === 'retryFile') this.reloadFile();
	}

	/** Ask for the file shown again, keeping its place. The file may not be listed, when the filter hides it. */
	private reloadFile() {
		const file = this.file;
		if (file !== null) this.selectFile({ kind: 'file', path: file.path, entry: file.entry }, true);
	}

	/** The changed file before or after the selected one. */
	private changedFile(direction: 1 | -1) {
		const files = this.rows.map((row, index) => ({ row, index })).filter(({ row }) => row.kind === 'file' && row.entry !== null);
		return files[files.findIndex(({ row }) => row.path === this.selected) + direction] ?? null;
	}

	private canStep(direction: 1 | -1) {
		const file = this.file;
		if (file !== null && file.parsed !== null) {
			const next = file.block + direction;
			if (next >= 0 && next < file.parsed.blocks.length) return true;
		}
		return this.changedFile(direction) !== null;
	}

	/** Go to the next or previous change, continuing into the next or previous changed file. */
	private step(direction: 1 | -1) {
		const file = this.file;
		if (file !== null && file.parsed !== null) {
			const next = file.block + direction;
			if (next >= 0 && next < file.parsed.blocks.length) {
				file.block = next;
				this.revealBlock();
				return;
			}
		}
		const target = this.changedFile(direction);
		if (target === null) return;
		this.active = target.index;
		this.selectFile(target.row, false, direction === -1);
		this.revealActive();
	}

	/** Scroll the text to the current change. */
	private revealBlock() {
		const file = this.file, code = document.getElementById('code');
		if (file === null || file.parsed === null || code === null || file.parsed.blocks.length === 0) return;
		const at = file.parsed.blocks[file.block].row, height = code.clientHeight;
		code.scrollTop = Math.max(0, at - Math.floor(height / this.editor.lineHeight / 3)) * this.editor.lineHeight;
		this.markCurrentBlock();
		this.renderCodeRows();
		this.renderFileHead();
	}

	private openInDiffEditor() {
		const file = this.file;
		if (file === null) return;
		const entry = compareEntryFor(file.path, file.entry);
		api.postMessage({ command: 'openDiff', from: file.from, to: file.to, oldPath: entry.oldPath, newPath: entry.newPath, status: entry.status });
	}

	/* Splitter */

	private setupSash() {
		const sash = this.el.sash;
		sash.addEventListener('pointerdown', (event) => {
			sash.setPointerCapture(event.pointerId);
			const rect = this.el.main.getBoundingClientRect();
			const move = (e: PointerEvent) => {
				this.split = Math.min(0.85, Math.max(0.12, (e.clientY - rect.top) / rect.height));
				this.layout();
			};
			const up = () => {
				sash.removeEventListener('pointermove', move);
				sash.removeEventListener('pointerup', up);
				this.save();
			};
			sash.addEventListener('pointermove', move);
			sash.addEventListener('pointerup', up);
		});
		sash.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
			this.split = Math.min(0.85, Math.max(0.12, this.split + (event.key === 'ArrowUp' ? -0.05 : 0.05)));
			this.layout();
			this.save();
			event.preventDefault();
		});
	}

	/* Side picker */

	private openPicker(side: Side) {
		this.picker = { side, query: '', active: 0, moved: false, list: { options: [], more: {}, best: -1 } };
		const layer = this.el.pickerLayer, anchor = this.el[side + 'Side'].getBoundingClientRect();
		const width = Math.min(window.innerWidth - 16, Math.max(anchor.width, 440));
		layer.innerHTML = '<div class="picker" role="dialog" aria-label="Choose the ' + side + ' side" style="left:' + Math.max(8, Math.min(anchor.left, window.innerWidth - 8 - width)) + 'px;top:' + (anchor.bottom + 2) + 'px;width:' + width + 'px;max-height:' + Math.max(160, Math.min(520, window.innerHeight - anchor.bottom - 12)) + 'px">' +
			'<div class="pickerField">' + icon('search') + '<input id="pickerInput" role="combobox" aria-expanded="true" aria-controls="pickerList" aria-autocomplete="list" aria-label="Choose the ' + side + ' side" placeholder="Branch, tag, commit hash or message" autocomplete="off" spellcheck="false"></div>' +
			'<div class="pickerList" id="pickerList" role="listbox" aria-label="Branches, tags and commits"></div></div>';
		layer.hidden = false;
		const input = document.getElementById('pickerInput') as HTMLInputElement, list = document.getElementById('pickerList')!;
		input.addEventListener('input', () => {
			const picker = this.picker!;
			picker.query = input.value;
			picker.moved = false;
			this.renderPicker();
		});
		input.addEventListener('keydown', (event) => this.pickerKey(event));
		list.addEventListener('mousedown', (event) => {
			event.preventDefault();
			const target = event.target as Element;
			if (target.closest('[data-act="retryRefs"]') !== null) {
				this.requestRefs();
				this.renderPicker();
				return;
			}
			const option = target.closest<HTMLElement>('[data-index]');
			if (option !== null) this.choose(this.picker!.list.options[parseInt(option.dataset.index!)].rev);
		});
		this.renderPicker();
		input.focus();
	}

	private renderPicker() {
		const picker = this.picker, list = document.getElementById('pickerList');
		if (picker === null || list === null) return;
		const typing = picker.query.trim() !== '';
		picker.list = compareOptions(this.refs, picker.query, typing ? 200 : PICKER_GROUP_LIMIT);
		const options = picker.list.options;
		const current = picker.side === 'left' ? this.left : this.right, other = picker.side === 'left' ? this.right : this.left;
		if (!picker.moved) {
			// Start on the side's current choice, or on the closest match to what was typed
			const now = typing ? -1 : options.findIndex((option) => option.rev === current);
			picker.active = now >= 0 ? now : picker.list.best;
		}
		picker.active = Math.max(0, Math.min(picker.active, options.length - 1));
		let html = '', lastGroup = '';
		const more = (group: string) => {
			const count = picker.list.more[group as keyof CompareOptions['more']];
			return count ? '<div class="pickerMore" role="presentation">' + count.toLocaleString() + ' more. Type to narrow them down.</div>' : '';
		};
		options.forEach((option, index) => {
			if (option.group !== lastGroup) {
				html += more(lastGroup);
				if (GROUP_NAMES[option.group]) html += '<div class="pickerGroup" role="presentation">' + GROUP_NAMES[option.group] + '</div>';
				lastGroup = option.group;
			}
			const name = option.group === 'other' ? 'Use “' + option.name + '”' : option.name;
			const detail = option.group === 'commit' ? option.detail + ', ' + relativeDate(option.date!) : option.detail;
			const isCurrent = option.rev === current, isOther = option.rev === other;
			const meta = isCurrent ? icon('check') : isOther ? 'other side' : option.group === 'commit' || option.kind === 'head' ? (option.hash ?? '').substring(0, 8) : option.date !== null ? relativeDate(option.date) : '';
			html += '<div class="pickerOption' + (index === picker.active ? ' active' : '') + '" id="popt-' + index + '" role="option" aria-selected="' + (index === picker.active) + '" data-index="' + index + '"' +
				' aria-label="' + escapeHtml(name + (detail ? ', ' + detail : '') + (isCurrent ? ', chosen now' : isOther ? ', on the other side: choosing it swaps the sides' : '')) + '" title="' + escapeHtml(name + (detail ? ' — ' + detail : '')) + '">' +
				icon(option.kind) + '<span class="pname">' + escapeHtml(name) + '</span><span class="pdetail">' + escapeHtml(detail) + '</span><span class="pmeta">' + (isCurrent ? meta : escapeHtml(meta)) + '</span></div>';
		});
		html += more(lastGroup);
		if (options.length === 0) html = '<div class="pickerEmpty">No branch, tag or recent commit matches “' + escapeHtml(picker.query.trim()) + '”. To compare an older commit, type its hash.</div>';
		if (this.refsError !== null) html += '<div class="pickerEmpty err">' + icon('alert') + '<span>' + escapeHtml(this.refsError) + '</span><button type="button" class="textBtn" data-act="retryRefs">Retry</button></div>';
		else if (this.refs === null) html += '<div class="pickerEmpty">Loading branches and tags…</div>';
		list.innerHTML = html;
		document.getElementById('pickerInput')?.setAttribute('aria-activedescendant', options.length > 0 ? 'popt-' + picker.active : '');
		const active = document.getElementById('popt-' + picker.active);
		if (picker.active === 0) list.scrollTop = 0;
		else active?.scrollIntoView({ block: 'nearest' });
	}

	private pickerKey(event: KeyboardEvent) {
		const picker = this.picker;
		if (picker === null) return;
		const n = picker.list.options.length;
		const move = (to: number) => {
			if (n > 0) picker.active = to;
			picker.moved = true;
			this.renderPicker();
			event.preventDefault();
		};
		switch (event.key) {
			case 'ArrowDown': move((picker.active + 1) % Math.max(1, n)); break;
			case 'ArrowUp': move((picker.active - 1 + n) % Math.max(1, n)); break;
			case 'PageDown': move(Math.min(n - 1, picker.active + 10)); break;
			case 'PageUp': move(Math.max(0, picker.active - 10)); break;
			case 'Enter': {
				const option = picker.list.options[picker.active];
				if (option) this.choose(option.rev);
				event.preventDefault();
				break;
			}
			case 'Escape':
				this.closePicker(true);
				event.preventDefault();
				event.stopPropagation();
				break;
			case 'Tab':
				this.closePicker(false);
				break;
		}
	}

	/** Set one side. Choosing what the other side already shows swaps the two, rather than comparing a thing with itself. */
	private choose(rev: string) {
		const side = this.picker!.side;
		this.closePicker(true);
		const current = side === 'left' ? this.left : this.right, other = side === 'left' ? this.right : this.left;
		if (rev === current) return;
		if (rev === other) {
			this.swap();
			return;
		}
		if (side === 'left') this.left = rev; else this.right = rev;
		this.selected = null;
		this.load();
	}

	private closePicker(restoreFocus: boolean) {
		const side = this.picker?.side;
		this.picker = null;
		this.el.pickerLayer.hidden = true;
		this.el.pickerLayer.innerHTML = '';
		if (restoreFocus && side) this.el[side + 'Side'].focus();
	}
}

/** Identifies the two commits a list of paths was read for. */
function pathsKey(result: CompareResult) {
	return (result.from ?? '') + '\n' + (result.to ?? '');
}

/** How many columns a line takes, with tabs advancing to the next multiple of the tab size. */
function expandedLength(text: string, tabSize: number) {
	let length = 0;
	for (const c of text) length += c === '\t' ? tabSize - (length % tabSize) : 1;
	return length;
}

let charWidthCache = 0;
function measureCharWidth(container: HTMLElement) {
	if (charWidthCache > 0) return charWidthCache;
	const probe = document.createElement('span');
	probe.className = 'tx';
	probe.style.position = 'absolute';
	probe.style.visibility = 'hidden';
	probe.textContent = 'x'.repeat(100);
	container.append(probe);
	charWidthCache = probe.getBoundingClientRect().width / 100 || 7.5;
	probe.remove();
	return charWidthCache;
}

/** What the editor shows in place of the rest of a long line: how much of it there is. */
function moreLabel(chars: number) {
	return 'Show more (' + (chars < 1024 ? chars + ' chars' : chars < 1048576 ? (chars / 1024).toFixed(1) + ' KB' : (chars / 1048576).toFixed(1) + ' MB') + ')';
}

/** The transform that scrolls text sideways. */
function textShift(x: number) {
	return x === 0 ? '' : 'translateX(' + -x + 'px)';
}

/** A line's text, in its syntax colours, with the part that differs from the other side marked. */
function lineHtml(text: string, range: readonly [number, number] | null, tokens: ReadonlyArray<number> | null) {
	let html = '';
	for (const segment of syntaxSegments(text, tokens, range)) {
		const classes = syntaxClasses(segment.style) + (segment.changed ? ' chg' : '');
		const content = escapeHtml(text.substring(segment.start, segment.end));
		html += classes === '' ? content : '<span class="' + classes.trim() + '">' + content + '</span>';
	}
	return html;
}

function syntaxClasses(style: number) {
	if (style < 0) return '';
	const { colour, fontStyle, bracket } = unpackSyntaxStyle(style);
	let classes = colour > 1 ? ' k' + colour : '';
	if (fontStyle & SYNTAX_ITALIC) classes += ' fi';
	if (fontStyle & SYNTAX_BOLD) classes += ' fb';
	if (fontStyle & SYNTAX_UNDERLINE) classes += ' fu';
	if (fontStyle & SYNTAX_STRIKETHROUGH) classes += ' fs';
	if (bracket === SYNTAX_UNEXPECTED_BRACKET) classes += ' brx';
	else if (bracket > 0) classes += ' br' + (bracket - 1);
	return classes;
}

/**
 * Define the colour classes a file's tokens use: the theme's token colours, and the theme's bracket pair colours,
 * which repeat through the ones it sets, as in the editor.
 */
function applySyntaxColours(colours: ReadonlyArray<string | null>) {
	let element = document.getElementById('syntaxColours');
	if (element === null) {
		element = document.createElement('style');
		element.id = 'syntaxColours';
		document.head.appendChild(element);
	}
	let css = '';
	colours.forEach((colour, index) => {
		if (index > 1 && colour !== null && /^#[0-9a-f]{3,8}$/i.test(colour)) css += '.tx .k' + index + '{color:' + colour + '}';
	});
	const root = getComputedStyle(document.documentElement), brackets: string[] = [];
	for (let n = 1; n <= 6; n++) {
		const name = '--vscode-editorBracketHighlight-foreground' + n;
		if (!isTransparent(root.getPropertyValue(name).trim())) brackets.push(name);
	}
	if (brackets.length > 0) {
		for (let level = 0; level < SYNTAX_BRACKET_LEVELS; level++) css += '.tx .br' + level + '{color:var(' + brackets[level % brackets.length] + ')}';
	}
	if (!isTransparent(root.getPropertyValue('--vscode-editorBracketHighlight-unexpectedBracket-foreground').trim())) {
		css += '.tx .brx{color:var(--vscode-editorBracketHighlight-unexpectedBracket-foreground)}';
	}
	element.textContent = css;
}

/** Whether a theme colour is unset or fully transparent, so the editor wouldn't use it. */
function isTransparent(colour: string) {
	if (colour === '' || colour === 'transparent') return true;
	const hex = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/i.exec(colour);
	if (hex !== null) return parseInt(hex[1] ?? hex[2], 16) === 0;
	const rgba = /^rgba?\([^)]*[,/]\s*(0(?:\.0*)?|0?\.0+)\s*\)$/i.exec(colour);
	return rgba !== null;
}

new CompareApp(compareInitialState);
