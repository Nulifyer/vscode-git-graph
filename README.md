<p align="center">
  <img src="resources/icon.png" alt="Git Graphity icon" width="128" height="128">
</p>

<h1 align="center">Git Graphity</h1>

<p align="center">See your history. Find the change. Make your next move.</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=nulifyer.git-graphity">Install from Marketplace</a> ·
  <a href="https://github.com/Nulifyer/vscode-git-graph/releases/latest">Download VSIX</a> ·
  <a href="https://github.com/Nulifyer/vscode-git-graph/issues">Report an issue</a>
</p>

<p align="center">
  <img src="resources/readme/demo.gif" alt="A short demo of Git Graphity in VS Code: opening a commit's details from the graph, filtering the graph to one file and following it through a rename, and comparing main with a feature branch side by side" width="1000">
</p>

Git Graphity brings your repository history and Git workflows into one interactive view in VS Code. Explore branches, inspect changes, search every commit, and manage worktrees and rebases without leaving your editor.

## Your repository, at a glance

Follow branches, merges, tags, stashes, and uncommitted changes in a color-coded graph. Pin branch lanes, collapse linear history, and highlight ancestry to keep the changes you care about in view. Virtualized rendering keeps the visible commit list small as you browse large histories.

<p align="center">
  <img src="resources/readme/graph.png" alt="The commit graph with colored branch lanes, labels for local and remote branches, a tag and a stash, and one commit opened to show its message and changed files" width="1000">
</p>

The view follows your active VS Code theme, including light, dark, and high-contrast themes. Keyboard navigation and accessible controls let you work beyond the mouse.

## Find the change you need

Type in the search box at the top of the view. It finds matching commits as you type, suggests files and folders to filter the graph to, and offers a search of the complete history with fuzzy matching, exact text, or regular expressions. Narrow that search by author, date, or path, then jump straight to the commit.

<p align="center">
  <img src="resources/readme/search.png" alt="The search box with the query preview: three matching files to filter the graph to, the matching loaded commits, and an option to search all history" width="1000">
</p>

Filter the graph to a file or folder to see only the commits that changed it. For a single file, turn on Follow renames to include its history from before it was renamed. To start from a file you have open, right-click it in the Explorer or its editor tab and choose **Show in Git Graphity**.

<p align="center">
  <img src="resources/readme/filter.png" alt="The graph filtered to src/storage/indexeddb.ts with Follow renames on: four commits, the oldest opened to show the file under its earlier name, src/storage.ts" width="1000">
</p>

## From history to action

- Inspect a commit's changed files in VS Code's diff editor and keep track of reviewed files.
- Compare any two branches, tags, commits or the working tree in the Compare view: both folder trees side by side, with each file's text colored as in the editor.
- Create, switch, merge, rebase, and delete branches. Fetch, pull, push, tag, and stash from the graph.
- List worktrees, create a separate workspace for another branch, and open it in VS Code.
- Plan a linear interactive rebase visually. Reorder commits, choose actions, and use VS Code's merge editor to resolve conflicts.

<p align="center">
  <img src="resources/readme/compare.png" alt="The Compare view showing only what feature/live-preview changed since it branched from main: both folder trees side by side, and main.ts compared line by line with syntax colors" width="1000">
</p>

<p align="center">
  <img src="resources/readme/rebase.png" alt="The Interactive rebase dialog listing five commits oldest first, one set to squash with its combined message open for editing, and one set to fixup" width="1000">
</p>

## Install

Search for **Git Graphity** in the Extensions view, or run:

```bash
code --install-extension nulifyer.git-graphity
```

For manual installation, download the VSIX from the [latest release](https://github.com/Nulifyer/vscode-git-graph/releases/latest). In VS Code, run **Extensions: Install from VSIX...** and select the downloaded file.

Requires VS Code **1.141.0 or newer**, Git on your PATH, and a trusted workspace with a repository on disk. Desktop and remote workspaces are supported.

## Get started

1. Open a folder containing a Git repository.
2. Run **Git Graphity: View Git Graphity (git log)** from the Command Palette, or select **Git Graphity** in the status bar.
3. Click a commit to inspect changes. Right-click a commit, branch, tag, or stash for Git actions.

Use the search box at the top of the view (**Ctrl/Cmd + F**) to find commits or filter the graph to a file. Open the **⋯** menu for Compare, file history, history search, worktrees, visual rebase, and layout controls.

## Make it yours

Open VS Code Settings and search for `@ext:nulifyer.git-graphity`. Adjust graph colors, labels, commit ordering, default actions, and keyboard shortcuts. The default graph palette follows your theme.

Repository configuration uses `.vscode/vscode-git-graphity.json`. Settings and saved state from earlier extension identities do not transfer automatically.

## Help and development

[Report an issue](https://github.com/Nulifyer/vscode-git-graph/issues) or read the [release notes](CHANGELOG.md). For local builds, tests, and contributions, see [CONTRIBUTING.md](CONTRIBUTING.md).
