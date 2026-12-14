import * as vscode from 'vscode';
import { Logger } from './logger';
import { getPathFromUri } from './utils';

const FILE_CHANGE_REGEX = /(^\.git\/(config|index|HEAD|packed-refs|refs\/stash|refs\/heads\/.*|refs\/remotes\/.*|refs\/tags\/.*)$)|(^(?!\.git).*$)|(^\.git[^\/]+$)/;

/** A refresh waits until there have been no file events for this long. */
const QUIET_PERIOD = 750;
/** While file events keep arriving, a refresh waits at most this long. */
const MAX_WAIT = 5000;
/** The time after a Git action in which its own late file events are still collected into a single refresh. */
const ACTION_SETTLE_PERIOD = 1500;

/**
 * Watches a Git repository for file events. Events that arrive while the watcher is muted are never lost: they cause a single refresh once it is unmuted.
 */
export class RepoFileWatcher {
	private readonly logger: Logger;
	private readonly repoChangeCallback: () => void;
	private readonly getGitDirs: (repo: string) => Promise<string[]>;
	private repo: string | null = null;
	private fsWatcher: vscode.FileSystemWatcher | null = null;
	private gitDirWatchers: vscode.FileSystemWatcher[] = [];
	private windowStateListener: vscode.Disposable | null = null;
	private windowFocused: boolean = true;
	private refreshTimeout: NodeJS.Timeout | null = null;
	private pendingSince: number | null = null;
	private muteCount: number = 0;
	private resumeAt: number = 0;

	/**
	 * Creates a RepoFileWatcher.
	 * @param logger The Git Graphity Logger instance.
	 * @param repoChangeCallback A callback to be invoked when the repository may have changed.
	 * @param getGitDirs Gets the directories containing a repository's Git data.
	 */
	constructor(logger: Logger, repoChangeCallback: () => void, getGitDirs: (repo: string) => Promise<string[]>) {
		this.logger = logger;
		this.repoChangeCallback = repoChangeCallback;
		this.getGitDirs = getGitDirs;
	}

	/**
	 * Start watching a repository for file events.
	 * @param repo The path of the repository to watch.
	 */
	public start(repo: string) {
		if (this.fsWatcher !== null) {
			// If there is an existing File System Watcher, stop it
			this.stop();
		}

		this.repo = repo;
		const fsWatcher = this.watch(repo, '**', '');
		this.fsWatcher = fsWatcher;
		this.getGitDirs(repo).then((gitDirs) => {
			// Ignore the result if the watcher was stopped or restarted in the meantime
			if (this.fsWatcher === fsWatcher) this.watchGitDirs(repo, gitDirs);
		}, () => { });

		// File events can be dropped by Visual Studio Code or the operating system, so also check for changes when the user returns to the window
		this.windowFocused = vscode.window.state.focused;
		this.windowStateListener = vscode.window.onDidChangeWindowState((state) => {
			const gainedFocus = state.focused && !this.windowFocused;
			this.windowFocused = state.focused;
			if (gainedFocus) this.queueRefresh();
		});
		this.logger.log('Started watching repo: ' + repo);
	}

	/**
	 * Stop watching the repository for file events.
	 */
	public stop() {
		if (this.fsWatcher !== null) {
			// If there is an existing File System Watcher, stop it
			this.fsWatcher.dispose();
			this.fsWatcher = null;
			this.gitDirWatchers.forEach((watcher) => watcher.dispose());
			this.gitDirWatchers = [];
			this.windowStateListener?.dispose();
			this.windowStateListener = null;
			this.logger.log('Stopped watching repo: ' + this.repo);
		}
		this.clearRefreshTimeout();
		this.pendingSince = null;
	}

	/**
	 * Hold back refreshes - Used while the Git Graphity View runs a Git action or loads data, so it isn't interrupted by a refresh.
	 */
	public mute() {
		this.muteCount++;
		this.clearRefreshTimeout();
	}

	/**
	 * Stop holding back refreshes. If anything changed in the meantime, a single refresh follows.
	 * @param settlePeriod The minimum time (in milliseconds) before that refresh.
	 */
	public unmute(settlePeriod: number = ACTION_SETTLE_PERIOD) {
		const now = (new Date()).getTime();
		this.muteCount = Math.max(0, this.muteCount - 1);
		this.resumeAt = Math.max(this.resumeAt, now + settlePeriod);
		if (this.muteCount > 0 || this.pendingSince === null) return;
		this.pendingSince = now;
		this.scheduleRefresh();
	}

	/**
	 * Stop holding back refreshes after loading data.
	 */
	public unmuteAfterLoad() {
		this.unmute(QUIET_PERIOD);
	}

	/**
	 * Watch the Git data of a repository that is stored outside of it (e.g. for linked worktrees and submodules).
	 * @param repo The path of the repository.
	 * @param gitDirs The directories containing the repository's Git data.
	 */
	private watchGitDirs(repo: string, gitDirs: string[]) {
		gitDirs.filter((gitDir) => gitDir !== repo + '/.git').forEach((gitDir) => {
			this.gitDirWatchers.push(
				this.watch(gitDir, '*', '.git/'),
				this.watch(gitDir + '/refs', '**', '.git/refs/')
			);
		});
	}

	/**
	 * Create a File System Watcher.
	 * @param base The path of the directory to watch. It can be outside of the workspace, which is only supported when using a `RelativePattern`.
	 * @param pattern The glob pattern of the files to watch within `base`.
	 * @param prefix The path of `base`, relative to a repository that contains its own Git data.
	 */
	private watch(base: string, pattern: string, prefix: string) {
		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(base), pattern));
		const onEvent = (uri: vscode.Uri) => {
			if ((prefix + getPathFromUri(uri).replace(base + '/', '')).match(FILE_CHANGE_REGEX)) this.queueRefresh();
		};
		watcher.onDidCreate(onEvent);
		watcher.onDidChange(onEvent);
		watcher.onDidDelete(onEvent);
		return watcher;
	}

	/**
	 * Record that the repository may have changed, and refresh as soon as that is allowed.
	 */
	private queueRefresh() {
		if (this.pendingSince === null) this.pendingSince = (new Date()).getTime();
		if (this.muteCount === 0) this.scheduleRefresh();
	}

	/**
	 * Schedule the pending refresh, replacing any existing schedule.
	 */
	private scheduleRefresh() {
		const now = (new Date()).getTime();
		const delay = Math.max(Math.min(QUIET_PERIOD, this.pendingSince! + MAX_WAIT - now), this.resumeAt - now, 0);

		this.clearRefreshTimeout();
		this.refreshTimeout = setTimeout(() => {
			this.refreshTimeout = null;
			this.pendingSince = null;
			this.repoChangeCallback();
		}, delay);
	}

	private clearRefreshTimeout() {
		if (this.refreshTimeout !== null) {
			clearTimeout(this.refreshTimeout);
			this.refreshTimeout = null;
		}
	}
}
