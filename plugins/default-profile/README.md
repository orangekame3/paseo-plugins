# Default Profile

A Paseo plugin that applies one of your host's Agent Profiles as a global default across all projects, and adds a profile switcher to new agent and New workspace composers.

Paseo remembers the provider and model you last used per project. This plugin makes new composers start from the same profile everywhere. Running agents are never changed.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/default-profile
```

Requires Paseo 0.17.4 or later.

## Setup

1. Create Agent Profiles in **Settings -> Host -> Agent profiles**.
2. Open **Settings -> Plugins -> Default Profile** and pick a default profile.
3. Optionally toggle auto-apply for New workspace and new agent drafts, and the composer profile switcher.

The Command Center item **Configure default profile** opens the same screen.

## Local development

```sh
cd plugins/default-profile
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests for shared helpers (Node 22.6+)
paseo plugin reload default-profile
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/`: composer item, New workspace project watcher, settings screen, profile loading.
- `shared/`: settings definition, profile helpers, and the scope registry that coordinates automatic applies. Pure and unit tested.
- `test/`: Node test runner suites.

## License

MIT. See [LICENSE](../../LICENSE).
