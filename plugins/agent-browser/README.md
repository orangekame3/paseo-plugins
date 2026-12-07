# Agent Browser

A Paseo plugin that gives every agent (Claude, Codex, Antigravity, ...) its own isolated [`agent-browser`](https://github.com/vercel-labs/agent-browser) session. On `agent.open.before` it sets `AGENT_BROWSER_SESSION=paseo-<agentId>` and, optionally, appends a short usage block to the system prompt. On `agent.archive.after` it runs `agent-browser --session paseo-<agentId> close`, best effort.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/agent-browser
```

Requires Paseo 0.18.0 or later and `agent-browser` on the daemon host (searched in `PATH`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`).

## Usage

1. Open **Settings -> Plugins -> Agent Browser** and check that the CLI status shows a version.
2. Start or resume an agent. It now runs with its own browser session and knows the `open` / `snapshot -i` / `click @eN` / `screenshot` / `close` workflow.
3. Turn off the **Browser** toggle in an agent's composer to opt that agent out (stores `agent-browser.enabled: false` in agent metadata).

Settings:

| Setting | Default | Effect |
| --- | --- | --- |
| `enabled` | `true` | Master switch for per-agent session isolation |
| `injectPrompt` | `true` | Append usage instructions to the system prompt |
| `cleanupOnArchive` | `true` | Close the agent's session when it is archived |

See [OVERVIEW.md](OVERVIEW.md) for exactly what the plugin runs, changes, and stores.

## Local development

```sh
cd plugins/agent-browser
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # Node 22.6+
paseo plugin reload agent-browser
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points.
- `client/`: composer Browser toggle and settings screen (React Native primitives and `@getpaseo/plugin/client/ui` only).
- `server/cli.ts`: absolute binary lookup and `--version` through `execCommand` (no shell, with timeouts).
- `server/session.ts`: `buildSessionName`, metadata opt-out check, and prompt text.
- `shared/`: settings, the status RPC contract, and plain constants only.
- `test/`: Node test runner suites. `server.test.mjs` drives the server entry through a fake plugin context.

## License

MIT. See [LICENSE](../../LICENSE).
