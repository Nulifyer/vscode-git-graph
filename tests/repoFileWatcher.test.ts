import * as date from './mocks/date';
import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });
jest.mock('../src/logger');

import { Logger } from '../src/logger';
import { RepoFileWatcher } from '../src/repoFileWatcher';

let logger: Logger;
let spyOnLog: jest.SpyInstance;

beforeAll(() => {
	logger = new Logger();
	spyOnLog = jest.spyOn(logger, 'log');
	jest.useFakeTimers({ legacyFakeTimers: true });
});

afterAll(() => {
	logger.dispose();
});

describe('RepoFileWatcher', () => {
	let repoFileWatcher: RepoFileWatcher;
	let callback: jest.Mock;
	let getGitDirs: jest.Mock;
	let spyOnSetTimeout: jest.SpyInstance;

	const START = 1587559258;

	/** Send an event from the File System Watcher that was created nth. */
	const sendEvent = (path: string, type: 'onDidCreate' | 'onDidChange' | 'onDidDelete' = 'onDidChange', watcher: number = 0) => {
		const mockedWatcher = (<jest.Mock>vscode.workspace.createFileSystemWatcher).mock.results[watcher].value;
		mockedWatcher[type].mock.calls[0][0](vscode.Uri.file(path));
	};
	const setFocused = (focused: boolean) => {
		(<jest.Mock>vscode.window.onDidChangeWindowState).mock.calls[0][0]({ focused });
	};
	const lastDelay = () => spyOnSetTimeout.mock.calls[spyOnSetTimeout.mock.calls.length - 1][1];

	beforeEach(() => {
		jest.clearAllTimers();
		date.setCurrentTime(START);
		callback = jest.fn();
		getGitDirs = jest.fn(async (repo: string) => [repo + '/.git']);
		spyOnSetTimeout = jest.spyOn(global, 'setTimeout');
		repoFileWatcher = new RepoFileWatcher(logger, callback, getGitDirs);
	});

	it('Should start and receive file events', () => {
		repoFileWatcher.start('/path/to/repo');
		sendEvent('/path/to/repo/file', 'onDidCreate');
		sendEvent('/path/to/repo/file', 'onDidChange');
		sendEvent('/path/to/repo/file', 'onDidDelete');
		jest.runOnlyPendingTimers();

		expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledTimes(1);
		expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledWith(expect.objectContaining({ base: '/path/to/repo', pattern: '**' }));
		expect(callback).toHaveBeenCalledTimes(1);
	});

	it('Should stop a previous active File System Watcher before creating a new one', () => {
		repoFileWatcher.start('/path/to/repo1');
		const watcher = repoFileWatcher['fsWatcher']!;
		sendEvent('/path/to/repo1/file');
		repoFileWatcher.start('/path/to/repo2');
		jest.runOnlyPendingTimers();

		expect(watcher.dispose).toHaveBeenCalledTimes(1);
		expect(callback).not.toHaveBeenCalled();
	});

	it('Should only dispose the active File System Watcher if it exists', () => {
		repoFileWatcher.stop();
		expect(spyOnLog).toHaveBeenCalledTimes(0);
	});

	it.each(['.git/config-x', '.git/FETCH_HEAD', '.git/index.lock', '.git/objects/ab/cd'])('Should ignore file events on %s', (file) => {
		repoFileWatcher.start('/path/to/repo');
		sendEvent('/path/to/repo/' + file);
		jest.runOnlyPendingTimers();
		expect(callback).not.toHaveBeenCalled();
	});

	it.each(['.git/HEAD', '.git/index', '.git/packed-refs', '.git/refs/remotes/origin/main', '.gitignore'])('Should refresh on file events on %s', (file) => {
		repoFileWatcher.start('/path/to/repo');
		sendEvent('/path/to/repo/' + file);
		jest.runOnlyPendingTimers();
		expect(callback).toHaveBeenCalledTimes(1);
	});

	describe('muting', () => {
		beforeEach(() => repoFileWatcher.start('/path/to/repo'));

		it('Should hold back events until unmuted, and then refresh once', () => {
			repoFileWatcher.mute();
			sendEvent('/path/to/repo/file1');
			sendEvent('/path/to/repo/file2');
			jest.runOnlyPendingTimers();
			expect(callback).not.toHaveBeenCalled();

			repoFileWatcher.unmute();
			expect(lastDelay()).toBe(1500);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
		});

		it('Should not refresh after being unmuted if nothing changed', () => {
			repoFileWatcher.mute();
			repoFileWatcher.unmute();
			jest.runOnlyPendingTimers();
			expect(callback).not.toHaveBeenCalled();
		});

		it('Should delay, not discard, events that arrive just after being unmuted', () => {
			repoFileWatcher.mute();
			repoFileWatcher.unmute();
			sendEvent('/path/to/repo/.git/refs/remotes/origin/main');
			expect(lastDelay()).toBe(1500);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
		});

		it('Should keep overlapping operations muted until both finish', () => {
			repoFileWatcher.mute();
			repoFileWatcher.mute();
			sendEvent('/path/to/repo/file');
			repoFileWatcher.unmute();
			jest.runOnlyPendingTimers();
			expect(callback).not.toHaveBeenCalled();
			repoFileWatcher.unmute();
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
		});

		it('Should hold back a refresh that was already scheduled', () => {
			sendEvent('/path/to/repo/file');
			repoFileWatcher.mute();
			jest.runOnlyPendingTimers();
			expect(callback).not.toHaveBeenCalled();
			repoFileWatcher.unmute();
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
		});

		it('Should leave time for the next step of a load before refreshing, however long the load took', () => {
			repoFileWatcher.mute();
			sendEvent('/path/to/repo/file');
			date.setCurrentTime(START + 60);
			repoFileWatcher.unmuteAfterLoad();
			expect(lastDelay()).toBe(750);
		});

		it('Should not shorten the settle period of an action when a load finishes', () => {
			repoFileWatcher.mute();
			repoFileWatcher.mute();
			repoFileWatcher.unmute();
			repoFileWatcher.unmuteAfterLoad();
			sendEvent('/path/to/repo/file');
			expect(lastDelay()).toBe(1500);
		});
	});

	it('Should limit how long continuous events can delay a refresh', () => {
		repoFileWatcher.start('/path/to/repo');
		sendEvent('/path/to/repo/file');
		expect(lastDelay()).toBe(750);
		date.setCurrentTime(START + 4.5);
		sendEvent('/path/to/repo/file');
		expect(lastDelay()).toBe(500);
		date.setCurrentTime(START + 6);
		sendEvent('/path/to/repo/file');
		expect(lastDelay()).toBe(0);
		jest.runOnlyPendingTimers();
		expect(callback).toHaveBeenCalledTimes(1);

		sendEvent('/path/to/repo/file');
		expect(lastDelay()).toBe(750);
	});

	describe('window focus', () => {
		beforeEach(() => repoFileWatcher.start('/path/to/repo'));

		it('Should refresh when the window regains focus', () => {
			setFocused(false);
			jest.runOnlyPendingTimers();
			expect(callback).not.toHaveBeenCalled();
			setFocused(true);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
		});

		it('Should ignore window state changes that keep the focus', () => {
			setFocused(true);
			jest.runOnlyPendingTimers();
			expect(callback).not.toHaveBeenCalled();
		});

		it('Should stop listening when stopped', () => {
			const listener = (<jest.Mock>vscode.window.onDidChangeWindowState).mock.results[0].value;
			repoFileWatcher.stop();
			expect(listener.dispose).toHaveBeenCalledTimes(1);
		});
	});

	describe('Git data outside of the repository', () => {
		beforeEach(() => getGitDirs.mockResolvedValue(['/main/.git/worktrees/linked', '/main/.git']));

		it('Should watch it for a linked worktree', async () => {
			repoFileWatcher.start('/linked');
			await Promise.resolve();
			const patterns = (<jest.Mock>vscode.workspace.createFileSystemWatcher).mock.calls.map(([pattern]) => pattern.base + ' ' + pattern.pattern);
			expect(patterns).toEqual(['/linked **', '/main/.git/worktrees/linked *', '/main/.git/worktrees/linked/refs **', '/main/.git *', '/main/.git/refs **']);

			sendEvent('/main/.git/worktrees/linked/HEAD', 'onDidChange', 1);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
			sendEvent('/main/.git/refs/heads/topic', 'onDidCreate', 4);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(2);
			sendEvent('/main/.git/FETCH_HEAD', 'onDidChange', 3);
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(2);

			const watchers = (<jest.Mock>vscode.workspace.createFileSystemWatcher).mock.results.map((result) => result.value);
			repoFileWatcher.stop();
			watchers.forEach((watcher) => expect(watcher.dispose).toHaveBeenCalledTimes(1));
		});

		it('Should not watch it if the watcher was stopped in the meantime', async () => {
			repoFileWatcher.start('/linked');
			repoFileWatcher.stop();
			await Promise.resolve();
			expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledTimes(1);
		});

		it('Should keep watching the repository if it can\'t be found', async () => {
			getGitDirs.mockRejectedValue('error');
			repoFileWatcher.start('/linked');
			await Promise.resolve();
			sendEvent('/linked/file');
			jest.runOnlyPendingTimers();
			expect(callback).toHaveBeenCalledTimes(1);
		});
	});
});
