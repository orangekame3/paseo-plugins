# Role Pipeline

A Paseo plugin that turns your host's Agent Profiles into a repeatable `Implement -> QA -> Fix loop -> Ready for Git Ops` workflow in any workspace. No models or providers are hardcoded: each role maps to one of your configured profiles, and Git operations only run when you hand an approved run to your Git Ops profile.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/role-pipeline
```

Requires Paseo 0.17.4 or later.

## Setup

1. Create Agent Profiles for the roles in **Settings -> Agent Profiles** (for example `Implementer`, `Reviewer & QA`, `Git Ops`).
2. Open **Settings -> Plugins -> Role Pipeline** and leave each role on Auto-detect or pick a profile. The screen shows the resolved profile per role.
3. Adjust fix rounds, the stage timeout, and display options.

Then, in an agent composer:

- `/qa [focus]`: Reviewer & QA reviews the uncommitted changes and ends with `VERDICT: APPROVE` or `VERDICT: CHANGES_REQUESTED`.
- `/ship <task>`: Implementer implements, Reviewer & QA reviews, and they loop on fixes until approved or the round limit.
- `/gitops [instructions]`: hands an approved run to the Git Ops profile. It never pushes unless you ask.

The **Role Pipeline** workspace panel (also from the **Pipeline** composer pill or the Command Center) shows progress, workers, verdict, findings, history, and the cancel, fix round, and Git Ops actions. See [OVERVIEW.md](OVERVIEW.md) for details on what the plugin reads and stores.

## Local development

```sh
cd plugins/role-pipeline
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests (Node 22.6+)
paseo plugin reload role-pipeline
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/`: workspace panel, timeline card, settings screen, workspace badge, host-scoped pipeline store (one live subscription per host).
- `server/`: `orchestrator.ts` (dependency-injected state machine: one run per workspace held through permission pauses, fix loop, cancel, timeouts, prompts), `paseo-env.ts` (Paseo agent, timeline, and metadata wiring), `git-context.ts` (bounded git summary), `settings-stream.ts` (pushes display settings to every client).
- `shared/`: settings, RPC, subscription and timeline contracts, card byte budget, profile resolution, verdict parser, shared pipeline store core, presentation helpers. Pure and unit tested.
- `test/`: Node test runner suites.

## License

MIT. See [LICENSE](../../LICENSE).
