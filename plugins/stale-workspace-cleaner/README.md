# Stale Workspace Cleaner

A Paseo plugin that archives worktree workspaces once the GitHub pull request for their branch is merged, including squash merges whose remote branch was deleted, and workspaces with no activity for a configurable number of days. Before archiving it checks for changes to tracked files, untracked files (except `paseo.json`), and unpushed commits, and keeps the workspace if it finds any. Pinned workspaces and workspaces with running agents are always kept. After archiving it runs `git worktree prune` once per repository.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/stale-workspace-cleaner
```

Requires Paseo 0.18.0 or later. Merged pull request detection needs the GitHub CLI (`gh`) logged in on the daemon machine; without it only the inactivity rule applies.

## Setup

1. Open **Settings -> Plugins -> Stale Workspace Cleaner**.
2. Run **Preview (Dry run)** and check the list. Each entry shows why it would be archived, such as `Merged PR #1234` or `Inactive 8d`.
3. Adjust **Grace period after merge**, **Inactive days**, and **Ignored untracked files** as needed, then **Save**.
4. Turn off **Archive inactive workspaces automatically** to let scheduled checks archive only merged pull request worktrees.

The Command Center item **Preview stale workspaces (dry run)** runs a preview and opens the report.

See [OVERVIEW.md](OVERVIEW.md) for exactly what the plugin runs, reads, and changes.

## Local development

```sh
cd plugins/stale-workspace-cleaner
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests and real-git integration tests (Node 22.6+, git 2.31+)
paseo plugin reload stale-workspace-cleaner
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/settings.tsx`: settings screen with preview, run, and the latest report.
- `server/cleaner.ts`: workspace evaluation (merged PR, inactivity, protections), the pre-archive recheck, archiving, and worktree pruning. Side effects are injectable for tests.
- `server/git.ts`: `git status -z` parsing with the untracked ignore list, pushed-state and merged-PR containment checks, repository root and prune helpers.
- `server/pr.ts`: merged pull request lookup through `gh` (`execFile`, no shell), cached once per repository per run.
- `server/exec.ts`, `server/scheduler.ts`, `server/metadata.ts`, `server/log.ts`: process runner, schedule and run lock, `workspaces.json` reader, logging.
- `shared/`: settings and RPC contracts.
- `test/`: Node test runner suite with a fake Paseo API, a fake `gh`, and real git repositories.

## License

MIT. See [LICENSE](../../LICENSE).
