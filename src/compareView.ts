import * as path from 'path';
import * as vscode from 'vscode';
import { CompareData } from './compareData';
import { getConfig } from './config';
import { DataSource } from './dataSource';
import { DiffSide, encodeDiffDocUri } from './diffDocProvider';
import { serializeWebviewState, standardiseCspSource } from './gitGraphityView';
import { Logger } from './logger';
import { RepoFileWatcher } from './repoFileWatcher';
import { SemanticTokens } from './semanticTokenStyles';
import { SyntaxEnvironment, SyntaxHighlighter, SyntaxThemeKind } from './syntaxHighlighter';
import { GitFileStatus } from './types';
import { UNCOMMITTED, getNonce, getRepoName, openFile, viewDiff } from './utils';
import { CompareEditorSettings, CompareFileContent, CompareFileStatus, CompareInitialState, CompareRequest, CompareResponse, CompareSyntax, parseUnifiedDiff } from './utils/compareModel';
import { Disposable, toDisposable } from './utils/disposable';

/**
 * The Compare view: two branches, tags, commits or the working tree, as aligned folder trees with the selected
 * file's text below. One view is shown at a time; opening another comparison reuses it.
 */
export class CompareView extends Disposable {
	public static current: CompareView | undefined;

	private readonly panel: vscode.WebviewPanel;
	private readonly data: CompareData;
	private readonly watcher: RepoFileWatcher;
	private readonly repo: string;
	private readonly initial: CompareInitialState;
	/** Loads the theme and grammars when a file is first coloured, and again after `restyle`. */
	private readonly highlighter: SyntaxHighlighter;
	/** Stops colouring a file once another file is asked for, or its colours go out of date. */
	private colouring: AbortController | null = null;

	/**
	 * Show two sides in the Compare view, creating it if needed.
	 * @param left A branch, tag, commit hash, or UNCOMMITTED for the working tree.
	 * @param right A branch, tag, commit hash, or UNCOMMITTED for the working tree.
	 * @param pick Open this side's picker, so the person can choose it.
	 */
	public static show(extensionPath: string, dataSource: DataSource, logger: Logger, repo: string, left: string, right: string, pick: 'left' | 'right' | null = null) {
		if (CompareView.current && CompareView.current.repo === repo) {
			CompareView.current.panel.reveal();
			CompareView.current.post({ command: 'set', left, right, pick });
			return;
		}
		CompareView.current?.dispose();
		CompareView.current = new CompareView(extensionPath, dataSource, logger, repo, { repo, repoName: getRepoName(repo), left, right, mode: 'all', pick });
	}

	private constructor(private readonly extensionPath: string, dataSource: DataSource, private readonly logger: Logger, repo: string, initial: CompareInitialState) {
		super();
		this.repo = repo;
		this.initial = initial;
		this.data = new CompareData((cwd, args) => dataSource.executeGit(cwd, args));
		this.highlighter = new SyntaxHighlighter(vscodeSyntaxEnvironment(logger));
		this.panel = vscode.window.createWebviewPanel('git-graphity-compare', 'Compare', getConfig().openNewTabEditorGroup, {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'media'))],
			retainContextWhenHidden: true
		});
		this.panel.iconPath = new vscode.ThemeIcon('diff-multiple');
		this.watcher = new RepoFileWatcher(logger, () => this.post({ command: 'refresh' }), (cwd) => dataSource.getGitDirs(cwd));

		this.registerDisposables(
			toDisposable(() => {
				if (CompareView.current === this) CompareView.current = undefined;
				this.watcher.stop();
			}),
			this.panel.onDidDispose(() => this.dispose()),
			this.panel.webview.onDidReceiveMessage((message: CompareRequest) => this.receive(message)),
			vscode.window.onDidChangeActiveColorTheme(() => this.restyle()),
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (CODE_SETTINGS.some((setting) => event.affectsConfiguration(setting))) this.restyle();
			}),
			vscode.extensions.onDidChange(() => this.restyle()),
			toDisposable(() => this.colouring?.abort()),
			this.panel
		);
		this.panel.webview.html = this.html();
	}

	private post(message: CompareResponse) {
		if (this.isDisposed()) return;
		this.panel.webview.postMessage(message).then(() => { }, () => this.logger.logError('Unable to send "' + message.command + '" to the Compare view.'));
	}

	private async receive(message: CompareRequest) {
		const repo = this.repo;
		switch (message.command) {
			case 'refs':
				try {
					this.post({ command: 'refs', requestId: message.requestId, refs: await this.data.getRefs(repo), error: null });
				} catch (error) {
					this.post({ command: 'refs', requestId: message.requestId, refs: null, error: errorText(error) });
				}
				break;
			case 'compare':
				try {
					const result = await this.data.compare(repo, message.left, message.right, message.mode, getConfig(repo).showUntrackedFiles);
					this.panel.title = result.left.label + ' ↔ ' + result.right.label;
					if (result.left.hash === null || result.right.hash === null) this.watcher.start(repo); else this.watcher.stop();
					this.post({ command: 'compare', requestId: message.requestId, result, error: null });
				} catch (error) {
					this.post({ command: 'compare', requestId: message.requestId, result: null, error: errorText(error) });
				}
				break;
			case 'paths':
				try {
					this.post({ command: 'paths', requestId: message.requestId, paths: await this.data.paths(repo, message.from, message.to), error: null });
				} catch (error) {
					this.post({ command: 'paths', requestId: message.requestId, paths: null, error: errorText(error) });
				}
				break;
			case 'file': {
				this.colouring?.abort();
				const colouring = new AbortController();
				this.colouring = colouring;
				let content: CompareFileContent;
				try {
					content = await this.data.file(repo, message.from, message.to, message.oldPath, message.newPath, message.status, message.ignoreWhitespace);
				} catch (error) {
					this.post({ command: 'file', requestId: message.requestId, content: null, editor: null, error: errorText(error) });
					break;
				}
				if (content.kind !== 'diff' && content.kind !== 'same') {
					this.post({ command: 'file', requestId: message.requestId, content, editor: null, error: null });
					break;
				}
				// The text shows at once, set out as the editor would for its language; its colours follow
				const sides = diffSides(content.diff), shown = message.status === 'D' ? { path: message.oldPath, lines: sides.left } : { path: message.newPath, lines: sides.right };
				const editor = this.editorSettings(shown.path, shown.lines.length > 0 ? shown.lines[0] : '');
				this.post({ command: 'file', requestId: message.requestId, content, editor, error: null });
				// As in the editor, a working tree file also takes the colours of its language's semantic tokens. They are
				// asked for while the grammar colours the text.
				const side = message.from === null ? 'left' : message.to === null ? 'right' : null, file = side === 'left' ? message.oldPath : message.newPath;
				const tokens = side === null ? null : this.semanticTokens(file, colouring.signal);
				const syntax = await this.colour(sides, message.oldPath, message.newPath, colouring.signal);
				if (colouring.signal.aborted) break;
				this.post({ command: 'syntax', requestId: message.requestId, syntax, side: null });
				if (syntax === null || side === null || tokens === null) break;
				const semantic = await this.addSemanticColours(syntax, side, file, sides[side], tokens);
				if (semantic !== null && !colouring.signal.aborted) this.post({ command: 'syntax', requestId: message.requestId, syntax: semantic, side });
				break;
			}
			case 'openDiff': {
				const error = await this.openDiff(repo, message.from, message.to, message.oldPath, message.newPath, message.status);
				if (error !== null) this.post({ command: 'error', error });
				break;
			}
		}
	}

	/** The editor's settings for how a file's code is set out, for the file's language. */
	private editorSettings(file: string, firstLine: string): CompareEditorSettings {
		const uri = vscode.Uri.file(path.join(this.repo, file)), languageId = this.highlighter.languageOf(file, firstLine);
		const editor = vscode.workspace.getConfiguration('editor', languageId === null ? uri : { uri, languageId });
		return { fontSize: editor.get('fontSize'), lineHeight: editor.get('lineHeight'), letterSpacing: editor.get('letterSpacing'), tabSize: editor.get('tabSize'), stopRenderingLineAfter: editor.get('stopRenderingLineAfter') };
	}

	/** Colour both sides of a file as the editor would. */
	private async colour(sides: DiffSides, oldPath: string, newPath: string, signal: AbortSignal): Promise<CompareSyntax | null> {
		try {
			const result = await this.highlighter.highlight([{ path: oldPath, lines: sides.left }, { path: newPath, lines: sides.right }], signal);
			return result === null ? null : { colours: result.colours, left: result.files[0], right: result.files[1] };
		} catch (error) {
			this.logger.logError('Unable to colour ' + newPath + ' in the Compare view: ' + errorText(error));
			return null;
		}
	}

	/** The semantic tokens the editor shows for a working tree file, or null when it shows none. */
	private semanticTokens(file: string, signal: AbortSignal): Promise<SemanticTokens | null> {
		return editorSemanticTokens(vscode.Uri.file(path.join(this.repo, file)), () => this.highlighter.themeUsesSemanticTokens(), signal).catch((error: unknown) => {
			this.logger.logError('Unable to get the semantic tokens of ' + file + ' for the Compare view: ' + errorText(error));
			return null;
		});
	}

	/**
	 * Add the semantic token colours the editor shows to the working tree side, or return null when it shows none:
	 * semantic highlighting is off for the file, or no extension gives tokens for its language. Only that side's styles
	 * are returned; the other side is null.
	 */
	private async addSemanticColours(syntax: CompareSyntax, side: 'left' | 'right', file: string, lines: ReadonlyArray<string>, semanticTokens: Promise<SemanticTokens | null>): Promise<CompareSyntax | null> {
		const styles = syntax[side];
		if (styles === null) return null;
		try {
			const tokens = await semanticTokens;
			if (tokens === null) return null;
			const result = await this.highlighter.addSemanticTokens(syntax.colours, styles, lines, tokens);
			return result === null ? null : { colours: result.colours, left: side === 'left' ? result.file : null, right: side === 'right' ? result.file : null };
		} catch (error) {
			this.logger.logError('Unable to add semantic colours to ' + file + ' in the Compare view: ' + errorText(error));
			return null;
		}
	}

	/**
	 * The theme, a setting for how code looks or the installed grammars changed: show the file again. Colours on their
	 * way are dropped, as they may mix the old theme with the new one; the view asks for the file again.
	 */
	private restyle() {
		this.colouring?.abort();
		this.highlighter.reset();
		this.post({ command: 'restyle' });
	}

	/** Open one file in the VS Code diff editor, with the same sides as the Compare view. */
	private openDiff(repo: string, from: string | null, to: string | null, oldPath: string, newPath: string, status: CompareFileStatus) {
		const type = <GitFileStatus>status;
		if (from !== null) return viewDiff(repo, from, to ?? UNCOMMITTED, oldPath, newPath, type);
		if (to === null) return openFile(repo, newPath);
		// The working tree is on the left
		const left = status === 'A' ? encodeDiffDocUri(repo, oldPath, to, GitFileStatus.Deleted, DiffSide.Old) : vscode.Uri.file(path.join(repo, oldPath));
		const right = status === 'D' || status === 'U' ? encodeDiffDocUri(repo, newPath, to, GitFileStatus.Deleted, DiffSide.New) : encodeDiffDocUri(repo, newPath, to, type, DiffSide.New);
		return vscode.commands.executeCommand('vscode.diff', left, right, path.basename(newPath) + ' (Working tree ↔ ' + to.substring(0, 8) + ')', { preview: true }).then(
			() => null,
			() => 'Visual Studio Code was unable to open the diff editor for ' + newPath + '.'
		);
	}

	private html() {
		const nonce = getNonce(), media = (file: string) => this.panel.webview.asWebviewUri(vscode.Uri.file(path.join(this.extensionPath, 'media', file)));
		return `<!DOCTYPE html>
		<html lang="en">
			<head>
				<meta charset="UTF-8">
				<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${standardiseCspSource(this.panel.webview.cspSource)} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:;">
				<meta name="viewport" content="width=device-width, initial-scale=1.0">
				<link rel="stylesheet" type="text/css" href="${media('compare.min.css')}">
				<title>Compare</title>
			</head>
			<body>
				<div id="compare"></div>
				<script nonce="${nonce}">var compareInitialState = ${serializeWebviewState(this.initial)};</script>
				<script nonce="${nonce}" src="${media('compare.min.js')}"></script>
			</body>
		</html>`;
	}
}

/** Settings that change how code looks: its colours, and its font and spacing, which the editor's CSS variables carry. */
const CODE_SETTINGS = [
	'workbench.colorTheme', 'workbench.colorCustomizations', 'workbench.preferredDarkColorTheme', 'workbench.preferredLightColorTheme',
	'workbench.preferredHighContrastColorTheme', 'workbench.preferredHighContrastLightColorTheme',
	'window.autoDetectColorScheme', 'window.autoDetectHighContrast',
	'editor.tokenColorCustomizations', 'editor.semanticTokenColorCustomizations', 'editor.semanticHighlighting',
	'editor.bracketPairColorization', 'editor.maxTokenizationLineLength', 'files.associations',
	'editor.fontFamily', 'editor.fontSize', 'editor.fontWeight', 'editor.fontLigatures',
	'editor.lineHeight', 'editor.letterSpacing', 'editor.tabSize', 'editor.stopRenderingLineAfter'
];

/**
 * What the syntax highlighter reads from VS Code: the installed extensions, the theme in use and the editor's settings.
 * It reports problems to the extension's log.
 */
function vscodeSyntaxEnvironment(logger: Logger): SyntaxEnvironment {
	return {
		logger,
		extensions: () => vscode.extensions.all.map((extension) => ({ path: extension.extensionPath, manifest: extension.packageJSON })),
		settings: () => {
			const workbench = vscode.workspace.getConfiguration('workbench'), window = vscode.workspace.getConfiguration('window');
			const editor = vscode.workspace.getConfiguration('editor'), kind = vscode.window.activeColorTheme.kind;
			const themeKind: SyntaxThemeKind = kind === vscode.ColorThemeKind.Light ? 'light'
				: kind === vscode.ColorThemeKind.HighContrast ? 'highContrast'
					: kind === vscode.ColorThemeKind.HighContrastLight ? 'highContrastLight' : 'dark';
			const preferred = workbench.get<string>({ light: 'preferredLightColorTheme', dark: 'preferredDarkColorTheme', highContrast: 'preferredHighContrastColorTheme', highContrastLight: 'preferredHighContrastLightColorTheme' }[themeKind]);
			const current = workbench.get<string>('colorTheme');
			// With the theme following the system, the preferred theme for the system's scheme is the one in use
			const following = window.get<boolean>('autoDetectColorScheme', false) || (themeKind.startsWith('highContrast') && window.get<boolean>('autoDetectHighContrast', true));
			const names = following ? [preferred, current] : [current, preferred];
			return {
				themeKind,
				themeNames: names.filter((name): name is string => typeof name === 'string' && name !== ''),
				tokenColorCustomizations: editor.get('tokenColorCustomizations'),
				semanticTokenColorCustomizations: editor.get('semanticTokenColorCustomizations'),
				fileAssociations: vscode.workspace.getConfiguration('files').get<Record<string, string>>('associations') ?? {},
				maxLineLength: editor.get<number>('maxTokenizationLineLength', 20000)
			};
		},
		brackets: (languageId) => {
			const editor = vscode.workspace.getConfiguration('editor', { languageId });
			return {
				enabled: editor.get<boolean>('bracketPairColorization.enabled', true),
				independent: editor.get<boolean>('bracketPairColorization.independentColorPoolPerBracketType', false)
			};
		}
	};
}

interface DiffSides {
	readonly left: string[];
	readonly right: string[];
}

/** Each side's lines of a diff. Each side is whole, as the diff has every line as context. */
function diffSides(diff: string): DiffSides {
	const left: string[] = [], right: string[] = [];
	for (const row of parseUnifiedDiff(diff).rows) {
		if (row.left !== null) left.push(row.left.text);
		if (row.right !== null) right.push(row.right.text);
	}
	return { left, right };
}

/** How long to wait before each ask for semantic tokens, while the language's extension starts or its server loads. */
const SEMANTIC_RETRY_MS = [0, 500, 1500, 3000];

/**
 * The semantic tokens VS Code's editor would show for a file on disk, or null when it would show none. The file is
 * opened as a document, without an editor, so the extension for its language can give tokens for it.
 * @param themeUsesSemanticTokens Whether the theme turns semantic highlighting on, for when the setting leaves it to the theme.
 */
async function editorSemanticTokens(uri: vscode.Uri, themeUsesSemanticTokens: () => Promise<boolean>, signal: AbortSignal): Promise<SemanticTokens | null> {
	let document: vscode.TextDocument;
	try {
		document = await vscode.workspace.openTextDocument(uri);
	} catch {
		// Not in the working tree, such as a deleted file
		return null;
	}
	const enabled = vscode.workspace.getConfiguration('editor.semanticHighlighting', { uri, languageId: document.languageId }).get<unknown>('enabled');
	if (enabled === false || (enabled !== true && !(await themeUsesSemanticTokens()))) return null;
	const version = document.version;
	for (const wait of SEMANTIC_RETRY_MS) {
		if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
		if (signal.aborted || document.isClosed || document.version !== version) return null;
		// The extension giving tokens may not have started yet, so ask for the legend each time too
		const legend = await vscode.commands.executeCommand<vscode.SemanticTokensLegend | undefined>('vscode.provideDocumentSemanticTokensLegend', uri);
		if (!legend) continue;
		const tokens = await vscode.commands.executeCommand<vscode.SemanticTokens | undefined>('vscode.provideDocumentSemanticTokens', uri);
		if (signal.aborted || document.version !== version) return null;
		if (!tokens) continue;
		const lines: string[] = [];
		for (let line = 0; line < document.lineCount; line++) lines.push(document.lineAt(line).text);
		return { types: legend.tokenTypes, modifiers: legend.tokenModifiers, data: tokens.data, language: document.languageId, lines };
	}
	return null;
}

function errorText(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}
