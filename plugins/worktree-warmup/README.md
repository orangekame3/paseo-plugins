# Worktree Warmup

A Paseo plugin that prepares new git worktrees. On `worktree.create.after` it safely copies ignored local files (`.env`, `.envrc`, `.npmrc`, and so on) from the source checkout into the new worktree, optionally runs a setup command such as `pnpm install --frozen-lockfile`, and shows `Warming` / `Warmed` / `Partial` / `Warmup failed` badges under each workspace in the sidebar.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/worktree-warmup
```

Requires Paseo 0.17.4 or later.

## Setup

1. Open **Settings -> Plugins -> Worktree Warmup**.
2. Adjust the copy and exclude patterns (one per line, `*` allowed in the last path segment).
3. Optionally turn on a setup command: **Auto-detect** picks an install command from the lockfile, **Custom** runs your own.

Warm up an existing worktree with `/warmup [setup]`, the **Worktree Warmup** workspace panel, or **Warm up worktree** in the Command Center.

Setup commands run on the daemon host with the daemon user's permissions and are off by default. See [OVERVIEW.md](OVERVIEW.md) for what the plugin reads, copies, and stores.

## Local development

```sh
cd plugins/worktree-warmup
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit and filesystem tests (Node 22.6+, git)
paseo plugin reload worktree-warmup
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/`: workspace panel, workspace badge, settings screen, refresh signals and badge visibility.
- `server/`: `copy-files.ts` (copier with size and count caps), `contained-fs.ts` (opens that refuse a symlink in any path component: `O_NOFOLLOW_ANY` on macOS, fd-anchored traversal on Linux), `coordinator.ts` (one run per worktree, supersede and cancel, history), `exec.ts` (bounded shell runner with timeout and process-group kill), `runner.ts` (git worktree lookup and wiring), `metadata-queue.ts`, `settings-stream.ts`.
- `shared/`: settings, RPC and subscription contracts, pattern validation and glob matching, setup detection, `git worktree list --porcelain` parsing, presentation helpers. Pure and unit tested.
- `test/`: Node test runner suites. `ts-resolve.mjs` lets Node load modules that use extensionless relative imports.

## License

MIT. See [LICENSE](../../LICENSE).
