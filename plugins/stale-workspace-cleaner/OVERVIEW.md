Stale Workspace Cleaner archives worktree workspaces once the GitHub pull request for their branch is merged, and workspaces that have had no activity for a configurable number of days, 8 by default. It checks for uncommitted, untracked, and unpushed work first and keeps any workspace that has some.

## How it works

The daemon checks 30 seconds after the plugin starts and then on a fixed interval, 60 minutes by default. Each check looks at every workspace and archives the ones that are eligible for one of two reasons.

### Merged pull requests

For each worktree workspace, the plugin reads the checked out branch and the repository's `origin` remote. When `origin` is on GitHub, it lists the repository's last 200 merged pull requests with `gh pr list` once per repository per check, and matches the branch against each pull request's head branch. A pull request from a fork matches only a local branch named `owner/branch`. A branch named like `pr1234-...` or `owner/branch` that is not in the list is looked up with `gh pr view`.

The default branch never matches. The plugin reads it from GitHub with `gh repo view` and does not trust the local `origin/HEAD`, which can be missing or out of date. It also never matches `main`, `master`, `develop`, or `trunk`. When `gh repo view` fails, the plugin detects no merged pull requests in that repository, and only the inactivity rule applies.

A worktree counts as merged when all of these are true:

- The pull request was merged at least Grace period after merge hours ago.
- The workspace was created before the merge.
- The worktree's HEAD is the pull request's head commit or one of its ancestors. Commits made after the pull request are follow-up work, so the workspace is kept.

A merged worktree is archived without waiting for Inactive days. Local checkouts are never matched to pull requests, because they switch branches.

### Inactive workspaces

A workspace is inactive once its last activity is older than Inactive days. For a worktree, last activity is the newest timestamp among the workspace and every agent attached to it, including archived agents. For a local checkout, it is the newest timestamp among its attached agents, or the workspace creation time when it has no agents. Paseo updates the workspace time of every local checkout of a repository when one of them switches branches, so that time is not used.

### Protection

The plugin always keeps these workspaces:

- Pinned workspaces.
- Workspaces with an agent that is running or initializing, and workspaces that are running.
- Local checkout workspaces when Include local checkouts is off.
- Directory and checkout workspaces, which the plugin never archives.

With Skip dirty worktrees on, the plugin runs `git status` in the workspace and keeps it when it has changes to tracked files, dirty submodules, or untracked files outside Ignored untracked files. It also keeps a workspace whose commits are not on a remote branch. For a merged pull request, commits contained in the pull request's head count as pushed, so a squash-merged branch whose remote branch was deleted can be archived. Any git or file system error keeps the workspace.

Changes to tracked files always keep a merged pull request worktree, even with Skip dirty worktrees off.

After a real run archives one or more worktrees, the plugin runs `git worktree prune` once in each affected main repository. A prune failure is logged and does not fail the run.

The scheduled check needs a daemon session, which the plugin receives the first time the app connects to the host or an agent turn ends. Until then a due check waits and runs as soon as the session is available.

## Setup

Merged pull request detection needs the GitHub CLI, `gh`, logged in to the GitHub host of each repository. The plugin looks for `gh` on the daemon's `PATH` and in the usual Homebrew and Nix locations. Without `gh`, without a login, or for a repository that is not on GitHub, no pull request is detected and only the inactivity rule applies. Requires Paseo 0.18.0 or later.

## Settings

Open the settings from Settings, Plugins, or from the Command Center with Open Stale Workspace Cleaner settings. Changes apply after you select Save.

- Automatic cleanup turns the scheduled check on or off. Manual runs still work when it is off.
- Check interval sets how often the daemon checks, from 5 to 1440 minutes.
- Archive merged PR worktrees, on by default, turns pull request detection on or off for every run.
- Grace period after merge waits this many hours after the merge, from 0 to 168. The default is 0.
- Archive inactive workspaces automatically, on by default, lets scheduled checks archive inactive workspaces. When it is off, scheduled checks archive only merged pull request worktrees, and Preview and Run cleanup now still include inactive workspaces.
- Inactive days sets the inactivity threshold, from 1 to 365.
- Skip dirty worktrees, on by default, runs the git checks described above. When it is off, merged pull request worktrees are still checked for changes to tracked files.
- Ignored untracked files lists paths, relative to the worktree root and separated by commas, that do not count as local work. The default is `paseo.json`. A path that ends in `/` covers a folder.
- Include local checkouts, on by default, lets the plugin archive inactive local checkout workspaces. Archiving a local checkout hides the workspace and does not delete the folder.

Preview (Dry run) lists what would be archived without changing anything. Each entry shows its reason, such as Merged PR #1234 or Inactive 8d. A real run re-reads each workspace, its agents, its pull request match, and its git state right before archiving it and skips it if anything changed. A run stops before archiving anything if the workspace or agent list cannot be read completely, and stops when the plugin is disabled or reloaded. Run cleanup now archives eligible workspaces after a confirmation. The Command Center item Preview stale workspaces runs a preview and opens the report.

## What it reads and changes

The plugin reads workspaces and agents through the Paseo daemon, runs `git` commands in each candidate's directory, and reads `projects/workspaces.json` in the daemon home for timestamps the SDK does not expose. The only `git` command that changes anything is `git worktree prune`. It calls `gh`, which sends the repository name and pull request queries to GitHub with your `gh` login. It sends nothing else off the daemon machine. It archives workspaces only through the Paseo workspace archive action. Each run writes its decisions to the plugin logs.
