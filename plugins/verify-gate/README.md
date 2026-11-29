# Verify Gate

A Paseo plugin that runs your project's verification command when an agent finishes a turn, posts a pass/fail evidence card into the agent's timeline, and shows `Verified` / `Failed` / `Verifying` badges under each workspace in the sidebar.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/verify-gate
```

Requires Paseo 0.17.4 or later.

## Setup

1. Open **Settings -> Plugins -> Verify Gate**.
2. Optionally set a default command (for example `npm test`). When empty, the plugin detects one from `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, a Taskfile `check` task, or a Makefile `test` target.
3. Adjust the timeout and automatic run options.
4. Optionally turn on **Auto-followup** so a failed or timed out automatic run is sent back to the agent to fix, up to a retry limit (1 to 10, default 2). It is off by default and never applies to manual runs.

Run a check manually with `/verify [command]` in an agent composer, the **Verify** composer pill, or **Run verification gate** in the Command Center.

Verification commands run on the daemon host with the daemon user's permissions. See [OVERVIEW.md](OVERVIEW.md) for what the plugin reads and stores.

## Local development

```sh
cd plugins/verify-gate
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests (Node 22.6+)
paseo plugin reload verify-gate
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/`: evidence card renderer, workspace badge, settings screen, refresh hub (one status refetch per query client).
- `server/`: `exec.ts` (bounded shell runner with timeout and process-group kill), `coordinator.ts` (one run per workspace, generation tokens, card updates), `settings-stream.ts` (pushes display settings to every client), `runner.ts` (repo inspection, git, Paseo wiring).
- `shared/`: settings, RPC, subscription and timeline contracts, card byte budget, command detection, output truncation, auto-followup policy and prompt (`followup.ts`), presentation helpers. Pure and unit tested.
- `test/`: Node test runner suites.

## License

MIT. See [LICENSE](../../LICENSE).
