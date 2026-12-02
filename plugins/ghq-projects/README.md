# GHQ Projects

A Paseo plugin that searches the repositories [`ghq`](https://github.com/x-motemen/ghq) manages and registers them as Paseo projects or launches workspaces from them.

- **GHQ Projects screen** (sidebar row and `Open GHQ Projects` in the Command Center): incremental multi-word and fuzzy search, `All` / `Unregistered` / `Registered` tabs, Refresh, and per-repository `Worktree`, `Local`, and `Register` actions. Rows show a `Registered` badge and the number of active workspaces.
- **New workspace screen**: a `GHQ` field. Picking a repository registers it as a project so it shows up in the Project picker (plugins cannot set the picker directly), or creates a workspace right away if configured.
- **Settings**: GHQ path override, the New workspace field toggle and action, and default isolation.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/ghq-projects
```

Requires Paseo 0.17.4 or later, `ghq` on the host, and the `paseo` CLI on the host for registration.

## Setup

ghq is detected on PATH, then in `/etc/profiles/per-user/<user>/bin`, `~/.nix-profile/bin`, `/run/current-system/sw/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, and `~/go/bin`. Set **Settings -> Plugins -> GHQ Projects -> GHQ -> GHQ path** if it lives elsewhere.

## Local development

```sh
cd plugins/ghq-projects
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests for parsing, ranking, and the server (Node 22.6+)
paseo plugin reload ghq-projects
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points. The server registers the settings document and the `ghq.list-repos`, `ghq.search-repos`, and `ghq.register-project` RPCs.
- `server/ghq.ts`: ghq binary resolution, `ghq root --all` / `ghq list --full-path` scanning with a 15 s cache, and enrichment with Paseo projects and workspace counts.
- `server/paseo-cli.ts`: project registration through `paseo project create --json`, after checking for an existing project at the same path.
- `server/system.ts`: injectable process and file system access, executable lookup, and child environment (PATH, HOME, NO_COLOR).
- `shared/`: Zod contracts, the settings definition, and pure parsing and ranking (`parseGhqOutput`, `filterAndRankRepos`).
- `client/`: React Native UI only: the GHQ Projects screen, sidebar row, New workspace field, and settings screen.
- `test/`: Node test runner suites. One test runs the real `ghq` against a temporary root when ghq is installed.

## License

MIT. See [LICENSE](../../LICENSE).
