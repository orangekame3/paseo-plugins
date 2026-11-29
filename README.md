# paseo-plugins

Open-source plugins for [Paseo](https://paseo.sh).

## Plugins

| Plugin | Description |
| --- | --- |
| [`plugins/default-profile`](plugins/default-profile) | Apply a global default Agent Profile across all projects and switch profiles from the composer. |
| [`plugins/verify-gate`](plugins/verify-gate) | Run verification commands automatically after agent turns, show pass/fail proof cards and workspace badges, and optionally follow up on failures. |
| [`plugins/bot-fleet`](plugins/bot-fleet) | Attention-first bot roster, workspace status badges, and triage screen for parallel Paseo agents. |

### Optional / Prefer built-in Paseo features

These plugins remain in the repository for reference or specialized setups, but Paseo's official built-in features now cover most of their use cases:

| Plugin | Built-in Paseo alternative |
| --- | --- |
| [`plugins/role-pipeline`](plugins/role-pipeline) | Use Paseo's built-in [Orchestration](https://paseo.sh/docs/orchestration), [Agent profiles](https://paseo.sh/docs/agent-profiles) (`When to use` notes), and [Orchestration skills](https://paseo.sh/docs/skills) (`/paseo-handoff`, `/paseo-advisor`, `/paseo-committee`). Keep `role-pipeline` only if you specifically want a fixed `Implement -> QA -> Fix` state machine with mechanical `VERDICT:` gating. |
| [`plugins/worktree-warmup`](plugins/worktree-warmup) | Use Paseo's built-in [`.worktreeinclude`](https://paseo.sh/docs/worktrees/worktreeinclude) for copying gitignored files and `worktree.setup` in [`paseo.json`](https://paseo.sh/docs/worktrees) for dependency installation. Keep `worktree-warmup` only if you want host-wide copy/setup rules without committing per-repo config files. |

## Install

Install any plugin straight from this repository:

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/default-profile
paseo plugin add git:orangekame3/paseo-plugins:plugins/verify-gate
paseo plugin add git:orangekame3/paseo-plugins:plugins/bot-fleet
```

## Local development

```sh
git clone https://github.com/orangekame3/paseo-plugins.git
cd paseo-plugins/plugins/default-profile
npm install
paseo plugin install .
npm run typecheck
npm test
paseo plugin reload default-profile
```

Each plugin lives in its own directory under `plugins/` with its own `package.json`, `paseo-plugin.json`, and `OVERVIEW.md`. Plugins ship with no runtime dependencies beyond the libraries Paseo provides.

## License

[MIT](LICENSE)
