# Host Indicator

A Paseo plugin that shows which Paseo server runs each workspace: a host badge under every workspace in the sidebar, a host button in the top right of every workspace header, and a host pill above each agent's prompt input. The button and the pill open host and workspace details.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/host-indicator
```

Install it on every host you want to identify. Requires Paseo 0.18.0 or later.

## Setup

1. Open **Settings -> Plugins -> Host Indicator** (or **Configure Host Indicator** in the Command Center).
2. Optionally set a display label. When empty, the daemon's hostname is used.
3. Pick an icon and a sidebar badge tone, and choose where the indicator appears: workspace header, sidebar rows, and above the composer (**Show above composer**).

Settings are host-scoped, so each daemon keeps its own label. See [OVERVIEW.md](OVERVIEW.md) for what the plugin reads.

## Local development

```sh
cd plugins/host-indicator
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests (Node 22.6+)
paseo plugin reload host-indicator
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points. The client shares one host identity subscription between header buttons and composer pills.
- `client/`: sidebar badge, header popover, settings screen, `host-display.ts` (shared identity query merged with live settings), and `id-sync.ts` (keyed reconciliation: pages through all workspaces or agents, applies page values such as an agent's workspace only when the page is current and no live update is newer, and reconciles header buttons and composer pills across reconnects).
- `server/`: `identity.ts` (host facts from `node:os`), `identity-stream.ts` (pushes identity on every settings change).
- `shared/`: settings schema, `resolveHostLabel`, RPC and subscription contracts.
- `test/`: Node test runner suite.
