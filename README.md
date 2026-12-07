# paseo-plugins

Open-source plugins for [Paseo](https://paseo.sh).

## Plugins

| Plugin | Description |
| --- | --- |
| [`plugins/default-profile`](plugins/default-profile) | Apply a global default Agent Profile across all projects and switch profiles from the composer. |
| [`plugins/verify-gate`](plugins/verify-gate) | Run verification commands automatically after agent turns and show pass/fail proof cards and workspace badges. |
| [`plugins/bot-fleet`](plugins/bot-fleet) | Attention-first bot roster, workspace status badges, and triage screen for parallel Paseo agents. |
| [`plugins/role-pipeline`](plugins/role-pipeline) | Run a multi-agent implementation, review, and Git Ops pipeline. |
| [`plugins/worktree-warmup`](plugins/worktree-warmup) | Prepare new worktrees with dependency setup and configured file copies. |
| [`plugins/host-indicator`](plugins/host-indicator) | Show which Paseo server runs each workspace in both the sidebar and the workspace header. |
| [`plugins/agent-inbox`](plugins/agent-inbox) | A sidebar inbox for agent approvals, questions, errors, and finished turns that need your attention. |
| [`plugins/workspace-context`](plugins/workspace-context) | Show the current project, workspace, and Git branch with a per-project color in the workspace header and above every agent composer. |
| [`plugins/live-markdown`](plugins/live-markdown) | Preview Markdown files with automatic re-rendering on disk changes, manual reload, and a Preview/Source toggle. |
| [`plugins/branch-sync`](plugins/branch-sync) | Fetch from the remote when a workspace is created so new worktrees start from the latest remote commit, and fast-forward clean local checkouts. |

| [`plugins/stale-workspace-cleaner`](plugins/stale-workspace-cleaner) | Clean up workspaces for merged pull requests and inactive workspaces with configurable safety checks. |

## Install

Install any plugin straight from this repository:

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/default-profile
paseo plugin add git:orangekame3/paseo-plugins:plugins/verify-gate
paseo plugin add git:orangekame3/paseo-plugins:plugins/bot-fleet
paseo plugin add git:orangekame3/paseo-plugins:plugins/role-pipeline
paseo plugin add git:orangekame3/paseo-plugins:plugins/worktree-warmup
paseo plugin add git:orangekame3/paseo-plugins:plugins/host-indicator
paseo plugin add git:orangekame3/paseo-plugins:plugins/agent-inbox
paseo plugin add git:orangekame3/paseo-plugins:plugins/workspace-context
paseo plugin add git:orangekame3/paseo-plugins:plugins/live-markdown
paseo plugin add git:orangekame3/paseo-plugins:plugins/branch-sync
paseo plugin add git:orangekame3/paseo-plugins:plugins/stale-workspace-cleaner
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
