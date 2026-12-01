# Branch Sync

A Paseo plugin that runs `git fetch` whenever a workspace is created, so new worktrees branch off the latest remote commit. On `worktree.create.before` it fetches the base branch and fast-forwards the local base branch when it is safe; only when the local base cannot be moved does it point the new worktree at the remote-tracking ref. `worktree.create.after` follows the worktree to its final path. Everything a waiting hook awaits, settings and git alike, shares a 26 second budget, under Paseo's 30 second hook limit. On `workspace.create.before` it fetches and fast-forwards clean local folders. Each workspace in the sidebar shows `Synced` / `N behind` / `N ahead` / `Diverged` / `Fetch failed`.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/branch-sync
```

Requires Paseo 0.18.1 or later.

## Setup

1. Open **Settings -> Plugins -> Branch Sync**.
2. Optionally limit syncing to some branches with **Branch patterns** (`develop`, `main`, `release/*`).
3. Turn on **Strict mode** to block workspace creation when the fetch fails or the branch has diverged.

Sync an existing workspace with `/sync`, the **Branch Sync** workspace panel, or **Sync branch with remote** in the Command Center.

See [OVERVIEW.md](OVERVIEW.md) for exactly what the plugin runs, changes, and stores.

## Local development

```sh
cd plugins/branch-sync
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests and real-git integration tests (Node 22.6+, git 2.28+)
paseo plugin reload branch-sync
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/`: workspace panel, workspace row badge, settings screen, refresh signals and badge visibility.
- `server/`: `git-sync.ts` (fetch, ahead/behind, safe fast-forwards through `execFile`), `store.ts` (records by canonical path, pending worktree matching, workspace links, coalescing metadata writer), `settings-stream.ts`.
- `shared/`: settings, RPC and subscription contracts, branch pattern matching and base ref parsing, presentation helpers. Pure and unit tested.
- `test/`: Node test runner suites. `git-sync.integration.test.mjs` drives the server entry against a local bare remote.

## License

MIT. See [LICENSE](../../LICENSE).
