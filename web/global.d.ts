import * as GG from '../src/types';

declare global {
	const HistorySearch: typeof import('../src/utils/historySearch').HistorySearch;
	const searchText: typeof import('../src/utils/historySearch').searchText;
	const buildPathIndex: typeof import('../src/utils/pathSuggestions').buildPathIndex;
	const suggestPaths: typeof import('../src/utils/pathSuggestions').suggestPaths;
	const prefersPath: typeof import('../src/utils/pathSuggestions').prefersPath;
	const isPathPattern: typeof import('../src/utils/pathSuggestions').isPathPattern;
	const splitPath: typeof import('../src/utils/pathSuggestions').splitPath;
	type PathIndex = import('../src/utils/pathSuggestions').PathIndex;
	const historyViewport: typeof import('../src/utils/historyViewport').historyViewport;
	const foldHistory: typeof import('../src/utils/historyViewport').foldHistory;
	const pinnedHistoryLanes: typeof import('../src/utils/historyViewport').pinnedHistoryLanes;
	const tagMarkerCommits: typeof import('../src/utils/historyViewport').tagMarkerCommits;
	const graphThemeCandidates: typeof import('../src/utils/graphColours').graphThemeCandidates;
	const graphThemePalette: typeof import('../src/utils/graphColours').graphThemePalette;
	const graphLabelTextColour: typeof import('../src/utils/graphColours').graphLabelTextColour;
	const laneColourKey: typeof import('../src/utils/graphColours').laneColourKey;
	const assignLaneColours: typeof import('../src/utils/graphColours').assignLaneColours;
	type LaneColourRequest = import('../src/utils/graphColours').LaneColourRequest;

	/* Visual Studio Code API Types */

	function acquireVsCodeApi(): {
		getState: () => WebViewState | null,
		postMessage: (message: GG.RequestMessage) => void,
		setState: (state: WebViewState) => void
	};


	/* State Types */

	type Config = GG.GitGraphityViewConfig;

	const initialState: GG.GitGraphityViewInitialState;
	const globalState: GG.DeepReadonly<GG.GitGraphityViewGlobalState>;
	const workspaceState: GG.DeepReadonly<GG.GitGraphityViewWorkspaceState>;

	type AvatarImageCollection = { [email: string]: string };

	interface ExpandedCommit {
		index: number;
		commitHash: string;
		commitElem: HTMLElement | null;
		compareWithHash: string | null;
		compareWithElem: HTMLElement | null;
		commitDetails: GG.GitCommitDetails | null;
		fileChanges: ReadonlyArray<GG.GitFileChange> | null;
		fileTree: FileTreeFolder | null;
		avatar: string | null;
		codeReview: GG.CodeReview | null;
		lastViewedFile: string | null;
		loading: boolean;
		scrollTop: {
			summary: number,
			fileView: number
		};
		contextMenuOpen: {
			summary: boolean,
			fileView: number
		};
	}

	interface WebViewState {
		readonly layout?: { collapsed: boolean; pinnedBranches: string[]; expandedGroups: string[] };
		readonly currentRepo: string;
		readonly currentRepoLoading: boolean;
		readonly gitRepos: GG.GitRepoSet;
		readonly gitBranches: ReadonlyArray<string>;
		readonly gitBranchHead: string | null;
		readonly gitConfig: GG.GitRepoConfig | null;
		readonly gitRemotes: ReadonlyArray<string>;
		readonly gitStashes: ReadonlyArray<GG.GitStash>;
		readonly gitTags: ReadonlyArray<string>;
		readonly commits: GG.GitCommit[];
		readonly commitHead: string | null;
		readonly avatars: AvatarImageCollection;
		readonly currentBranches: string[] | null;
		readonly moreCommitsAvailable: boolean;
		readonly maxCommits: number;
		readonly onlyFollowFirstParent: boolean;
		readonly expandedCommit: ExpandedCommit | null;
		readonly scrollTop: number;
		readonly pathFilter?: GG.GitPathFilter | null;
		readonly findWidget: FindWidgetState;
		readonly settingsWidget: SettingsWidgetState;
	}


	/* Commit Details / Comparison View File Tree Types */

	interface FileTreeFile {
		readonly type: 'file';
		readonly name: string;
		readonly index: number;
		reviewed: boolean;
	}

	interface FileTreeRepo {
		readonly type: 'repo';
		readonly name: string;
		readonly path: string;
	}

	interface FileTreeFolder {
		readonly type: 'folder';
		readonly name: string;
		readonly folderPath: string;
		readonly contents: FileTreeFolderContents;
		open: boolean;
		reviewed: boolean;
	}

	type FileTreeLeaf = FileTreeFile | FileTreeRepo;
	type FileTreeNode = FileTreeFolder | FileTreeLeaf;
	type FileTreeFolderContents = { [name: string]: FileTreeNode };


	/* Dialog & ContextMenu shared base Target interfaces */

	const enum TargetType {
		Commit = 'commit',
		CommitDetailsView = 'cdv',
		Ref = 'ref',
		Repo = 'repo'
	}

	interface CommitOrRefTarget {
		type: TargetType.Commit | TargetType.Ref | TargetType.CommitDetailsView;
		elem: HTMLElement;
	}

	interface RepoTarget {
		type: TargetType.Repo;
	}

	interface CommitTarget extends CommitOrRefTarget {
		hash: string;
	}

	interface RefTarget extends CommitTarget {
		ref: string;
	}
}

export as namespace GG;
export = GG;
