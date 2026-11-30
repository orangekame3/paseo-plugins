# Workspace Context

A Paseo plugin that makes it unmistakable which project, workspace, and Git branch you are working in: a colored context button in every workspace header and a context pill above each agent's prompt input, both reading `project / workspace @ branch`. Pressing either opens the full context.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/workspace-context
```

Requires Paseo 0.18.0 or later.

## Setup

1. Open **Settings -> Plugins -> Workspace Context** (or **Configure Workspace Context** in the Command Center).
2. Choose where the context appears: workspace header and above the composer.
3. Choose whether labels include the workspace name and branch, and set the maximum label length (16 to 80).

Settings are host-scoped. See [OVERVIEW.md](OVERVIEW.md) for what the plugin reads.

## Local development

```sh
cd plugins/workspace-context
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests (Node 22.6+)
paseo plugin reload workspace-context
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points. The client observes the workspace list, the agent list, and the settings stream, and feeds them to one controller.
- `client/`: `context-controller.ts` (adds, updates, and removes header buttons and composer pills; sends only changed fields), `id-sync.ts` (keyed reconciliation across pages and reconnects), `project-icon.tsx` (colored project swatch icon), `context-popover.tsx`, and `settings-screen.tsx`.
- `server/`: `settings-stream.ts` (pushes settings on every change).
- `shared/`: `context-format.ts` (labels, titles, and list page mapping), `project-color.ts` (deterministic palette), settings schema, and subscription contract.
- `test/`: Node test runner suite.
