Branch Sync fetches from the remote whenever Paseo creates a workspace, so new worktrees start from the latest remote commit instead of a stale local branch. When it is safe, it also fast-forwards the local base branch and local checkouts. Each workspace in the sidebar shows whether it is synced, behind, ahead, diverged, or could not be fetched.

## How it works

The plugin uses four Paseo hooks.

### New branch worktrees

When you create a worktree that branches off a base branch such as `develop`, the plugin runs in `worktree.create.before`, before git creates the worktree:

1. It finds the base branch's upstream. Without an upstream, it uses `origin/<branch>` when an `origin` remote exists. Without either, it records "No remote" and does nothing else.
2. It runs `git fetch --no-tags -- <remote> <branch>` for that one branch.
3. It compares the local base branch with the remote-tracking branch.
   - Behind the remote, with "Fast-forward the local base branch" on: the plugin moves the local base branch forward to the fetched commit. A base branch that is not checked out anywhere is moved without touching any working tree. A base branch checked out with no changes to tracked files is updated with `git merge --ff-only`. When this works, the new worktree branches off the updated local branch as Paseo requested, so git does not set the remote base as the new branch's upstream.
   - Behind the remote, when the local base branch was not moved: this happens when the base branch is checked out with uncommitted changes, when the fast-forward fails or runs out of time, or when "Fast-forward the local base branch" is off. The new worktree then branches off the remote-tracking branch, such as `origin/develop`, so it still starts from the fetched commit. The local branch is left as it was.
   - Up to date: nothing changes.
   - Ahead of the remote: the local branch is used as it is, so local commits are kept.
   - Diverged: the local branch is used as it is, and the status is recorded.
4. When the base is already a remote-tracking branch, such as `origin/develop`, the plugin only fetches it.

### Existing branch worktrees

When you check out an existing branch into a new worktree, the plugin fetches it. If the local branch is behind, has no local commits, and is not checked out anywhere else, it is fast-forwarded before the worktree is created.

### Local folders

When you open a folder as a workspace, the plugin fetches the branch that is checked out there. If the branch is behind and has no uncommitted changes to tracked files, it runs `git merge --ff-only`. With uncommitted changes, it records "Behind, local changes" and leaves the folder alone. Detached HEADs and folders that are not git repositories are skipped.

### Linking to the workspace

Paseo can pick a different worktree path or branch name after the plugin has run, for example by adding a number when the name is taken. When `worktree.create.after` reports the worktree git actually created, the plugin moves its result to that path. A result whose requested path did not change stays where it is. Otherwise the plugin looks at results from the same source checkout that are less than 60 seconds old. It first looks for the exact branch name. If there is none, it looks for the requested name followed by a dash and a number, such as `feat-2` for `feat`, but not `feature-x`. If more than one result matches, the plugin links none of them rather than guess.

When Paseo finishes creating the workspace, the plugin links the result to it by the workspace's folder, shows it on the sidebar badge and in the Branch Sync panel, and writes a compact status into the workspace's plugin metadata.

### Time limit

Paseo waits at most 30 seconds for these hooks. Everything a hook waits on shares a 26 second budget that starts when the hook starts: reading settings, every git command, and saving the result. If your saved settings cannot be read, are invalid, or take more than 3 seconds to load, the plugin skips the automatic sync without running git. It never falls back to the default settings here, because they could turn syncing on, drop your branch patterns, or turn off strict mode. Manual syncs are not affected. Each command's timeout is its own limit or the time left, whichever is shorter, and git is stopped when Paseo cancels the hook. When the budget runs out during the fetch, the result is "Fetch failed". When too little time is left after the fetch, the plugin skips the optional fast-forward and records why. Outside strict mode, workspace creation always continues.

## Strict mode

Strict mode is off by default. With it off, a failed fetch or a diverged branch is recorded and the workspace is created anyway. With it on, the plugin stops workspace creation with an error that explains what happened. A branch that only exists locally, with no upstream and no matching branch on `origin`, is recorded as "No remote" and is never treated as a failure.

## Statuses

- Synced: the remote had new commits, and the checkout or the new worktree now starts from them.
- Up to date: the branch already matches the remote.
- Behind: the branch is behind the remote and was not moved. The panel says why: fast-forwarding local checkouts is turned off, the branch is checked out in another worktree, git refused the fast-forward, or there was not enough time left.
- Behind, local changes: the checkout has uncommitted changes to tracked files, so it was left alone.
- Ahead of remote: the branch has local commits that are not on the remote. They are kept.
- Diverged: the branch and the remote both have commits the other does not.
- Fetch failed: the fetch failed, timed out, or was cancelled.
- No remote: the branch has no upstream, and either the repository has no `origin` remote or `origin` has no branch with this name.

## Syncing a workspace yourself

- Type `/sync` in a workspace.
- Choose "Sync branch with remote" in the Command Center.
- Open the Branch Sync panel with "Open Branch Sync" and press "Sync now".

A manual sync fetches the workspace's current branch and fast-forwards it when it is behind and has no uncommitted changes to tracked files. Manual syncs ignore the branch patterns.

## Settings

Open Settings, then Plugins, then Branch Sync, or choose "Configure Branch Sync" in the Command Center.

- Sync when a workspace is created: on by default.
- Fast-forward the local base branch: on by default.
- Branch patterns: one pattern per line or comma separated, such as `develop`, `main`, or `release/*`. `*` matches within one part of a branch name and `**` matches across parts. Empty syncs every branch.
- Fetch timeout: from 3 to 20 seconds. The default is 15. The fetch also stops when the hook's 26 second budget runs out.
- Sync local workspaces: also fetch for local folders and existing branch worktrees. On by default.
- Fast-forward local checkouts: on by default.
- Strict mode: off by default.
- Show workspace badges: shows the status under each workspace in the sidebar. Changes apply to every connected client right away.

Branch patterns and the fetch timeout are saved with the Save button. Restore defaults resets every setting.

## Data access

- The plugin runs `git` on the daemon host with the daemon user's permissions and git credentials. Fetches contact the repository's configured remotes. Credential prompts are turned off, so a fetch that needs interactive input fails instead of waiting.
- Every git command runs without a shell and with a timeout.
- It can move local branches forward and run `git merge --ff-only` in checkouts that have no uncommitted changes to tracked files. It never rewrites history, never resets, and never touches a checkout with uncommitted changes to tracked files.
- Sync results are kept in daemon memory and sent to connected Paseo clients. They include the status, the path, the branch and remote names, ahead and behind counts, and short git error messages.
- A compact status with the branch name and counts is written to the workspace's plugin metadata.
- Settings are stored on the host and shared by every client connected to it.

## Limitations

- Requires Paseo 0.18.1 or later. Sidebar badges need a client that supports them and are skipped on older clients.
- Sync results are cleared when the plugin or daemon restarts. Workspace metadata keeps the last compact status.
- Only the base branch is fetched, not every branch or tag.
- When the local base branch could not be fast-forwarded and the new worktree branches off a remote-tracking branch, git may set that branch as the new branch's upstream, depending on how Paseo creates the worktree and your `branch.autoSetupMerge` setting.
- When two worktrees are created from the same checkout within 60 seconds with the same branch name and Paseo changes both paths, the plugin cannot tell them apart. Neither gets a badge.
- Manual syncs are not bound by Paseo's hook limit and stop after 60 seconds.
- A fetch over SSH that needs a passphrase or host key confirmation fails at the timeout.
