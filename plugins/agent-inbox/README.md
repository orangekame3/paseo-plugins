# Agent Inbox

A Paseo plugin that collects everything your agents need from you into one sidebar inbox.

- **Sidebar**: an `Inbox` row with an unread count colored by the most urgent item, plus the top unread items (`Approve`, `Question`, `Error`, `Done`). Press one for a quick triage popover with Approve / Deny, Mark read, and Open in Inbox.
- **Inbox screen**: live counts, filter chips (`Unread`, `Approvals`, `Questions`, `Completed`, `Errors`, `Read`), Mark all read, Clear read, Refresh, and cards with Open Agent, Approve / Deny, Mark read, and Dismiss.
- **Command Center**: `Open Agent Inbox`.

Items are ordered approval > question > error > completed, newest first. Items from subagents (agents with a parent agent, which the parent handles) and background agents are hidden unless you turn them on in settings. Questions are detected from the final assistant message in English and Japanese, ignoring code blocks, inline code, and URLs. Permission requests are only answered when you press Approve or Deny.

## Installation

```sh
paseo plugin add git:orangekame3/paseo-plugins:plugins/agent-inbox
```

Requires Paseo 0.17.4 or later.

## Setup

Adjust display options in **Settings -> Plugins -> Agent Inbox -> Display**: sidebar rows, categories, background agents, and subagents (`Include subagents`, off by default).

## Local development

```sh
cd plugins/agent-inbox
npm install
paseo plugin install .   # install this checkout into Paseo
npm run typecheck
npm test                 # unit tests for shared logic and the server store (Node 22.6+)
paseo plugin reload agent-inbox
```

## Layout

- `index.client.tsx` / `index.server.ts`: entry points. The server owns the inbox: it registers the settings document, the `inbox.stream` subscription, the mark-read / dismiss / clear-read / refresh RPCs, and the lifecycle hooks.
- `server/store.ts`: in-memory inbox with debounced, atomic JSON persistence at `<PASEO_HOME>/plugin-data/agent-inbox/state.json`, the hook transitions (`agent.turn.before/after`, `agent.permission.before/after`, `agent.archive.after`, `agent.close.after`), and the sync with the live agent list. Shared logic is injected (`server/deps.ts`) so the store runs under `node --test`.
- `shared/`: Zod contracts, the settings definition, the pure classifier (final assistant message extraction, previews, question detection), and the pure inbox model (ordering, filters, counts, sidebar selection, permission responses).
- `client/`: React Native UI only: sidebar item and popover, Inbox screen, settings screen, shared components, and the `useInbox` subscription hook.
- `test/`: Node test runner suites.

## License

MIT. See [LICENSE](../../LICENSE).
