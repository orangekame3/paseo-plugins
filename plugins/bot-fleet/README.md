# Bot Fleet

A Paseo plugin that turns parallel agents into status-reactive bots and keeps the ones that need you on top.

- **Sidebar**: a Bot Fleet row with a live attention count, plus the top agents as compact rows. Press one for a quick triage popover with Approve / Deny.
- **Workspace badges**: the most urgent agent status per workspace row (`Approval`, `Error`, `Working`, `Ready`).
- **Bot Fleet screen**: attention-first triage (pending permissions -> errors -> working -> idle), roles from your host's Agent Profiles, workspace and branch context, explicit Approve / Deny, and Open agent.
- **Command Center**: `Open Bot Fleet`.

Permission requests are only answered when you press Approve or Deny.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/bot-fleet
```

Requires Paseo 0.17.4 or later.

## Setup

1. Optionally create Agent Profiles in **Settings -> Host -> Agent profiles** so bots show role names instead of provider ids.
2. Adjust display options in **Settings -> Plugins -> Bot Fleet -> Display**.

## Local development

```sh
cd plugins/bot-fleet
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests for shared logic (Node 22.6+)
paseo plugin reload bot-fleet
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points. The server only registers the settings document.
- `client/`: sidebar item and popover, workspace badge, triage screen, settings screen, and the shared fleet store (one live agent subscription per host, released when the last surface unmounts or the plugin unloads).
- `shared/`: settings definition, inline SVG bot icons, the pure fleet model (classification, profile matching, ordering, rollups, permission responses), the pure permission summary (intent, warning, shell step parser, action cues), and the framework-free store core. Unit tested.
- `test/`: Node test runner suites.

## License

MIT. See [LICENSE](../../LICENSE).
