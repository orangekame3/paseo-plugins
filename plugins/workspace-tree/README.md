# workspace-tree

A client-only Paseo plugin that makes parent and child workspace hierarchies visible in the sidebar.

- **Workspace Tree sidebar view** (`addSidebarView`, id `workspace-tree`): projects → root workspaces → nested children, with collapse state, rollups, pinned section, and a filter.
  - Rows: status label, branch with workspace kind icon, diff stat, labels (2 + overflow), pin mark, relative time (shared 60 s ticker), host chip, and an "Archiving…" state.
  - Row actions: Pin/Unpin and two-step Archive (4 s confirm) on hover; on compact layouts, on the active row or after a long press.
  - Cascading actions: every row (tree, pinned, search) gets its descendants from `buildDescendantIndex` over `structure.entries` (ignores quick filters and collapse; skips background subtrees unless shown; cycle-safe). Pin/Unpin targets the row plus descendants not already in that state (`pinCascadeTargets`, run concurrently). Archive runs sequentially in post-order, children before parent (`archiveCascadeTargets`). `runBatch` keeps going after failures (rejections and `archiveResultError`), and `formatBatchError` makes one toast (`Could not archive 2 of 3 workspaces: …`). The confirm step shows a `+N` count in the danger color.
  - Project headers: whitespace and a hairline between sections, a two-letter monogram with a stable tint, semibold name, muted count, and a `+` button that opens the project to create a new workspace (`navigation.openProject`).
  - Agent role pills (`showAgentRoles`: active / all / never): role from the `role` label, then model or title conventions (neon/antigravity → Orchestrator, opus → Implementer, astra → Reviewer, sol → Git Ops), then provider. Up to 3 pills + overflow, most urgent first; tapping opens the agent.
  - Calm status: only non-done workspaces get a colored dot or label.
  - Quick filter chips (`quickFilter`: all / active / attention / worktrees) under the search field, each with a live count from `countQuickFilters`. Active = non-done, pinned, open, or activity within 24 h (`ACTIVE_WINDOW_MS`). Non-`all` filters keep matches plus their ancestors and the open workspace (`row.contextOnly`, dimmed), and force kept parents and collapsed projects open (saved collapse state is untouched). Chips hide while a search is active.
  - Older folding (`collapseOlderAfterDays`: 0 / 1 / 3 / 7, default 3): a root tree whose every node is `isOlderIdle` (known activity older than N days, done, not pinned, not open) moves under a per-project `Older (N)` row (`OlderRow`, closed by default, open keys in `expandedOlderProjectKeys`). Off for searches and non-`all` filters.
- **Workspace hierarchy badge** (`addWorkspaceRowBadgeItem`, id `workspace-hierarchy`): `↳ Parent`, `7 sub · 1 input`, or both, on default sidebar rows.
- **Settings screen** (`addSettingsScreen`): sort order, older folding threshold, branch names, empty projects, background workspaces, row details (status label, diff stat, relative time, labels, workspace kind, host mode, agent roles, row actions), badges, an Expand all action, and a Fold all action for Older rows.

Requires Paseo `>=0.18.0`. After installing, choose **Workspace Tree** in **Settings › Sidebar › Sidebar view**.

## Layout

```text
workspace-tree/
  paseo-plugin.json
  index.client.tsx          registrations
  client/
    sidebar-view.tsx        tree view orchestration, top bar, minute and 5-minute tickers
    workspace-row.tsx       workspace row, meta line, cascading pin/archive actions
    project-header.tsx      project section header
    quick-filters.tsx       quick filter chips with counts
    older-row.tsx           per-project Older (N) toggle row
    parts.tsx               shared small components
    workspace-badge.tsx     default sidebar row badge
    settings-screen.tsx     plugin settings tab
    structure.ts            one grouped useWorkspaces query for the tree shape
    use-tree-settings.ts    optimistic device settings with coalesced saves
    theme.ts                indicator colors and row metrics
  shared/
    settings.ts             defineSettings (device scope)
    tree-model.ts           pure logic: sort, search, quick filters, older folding, rollup, tree build, badge text, row detail formatting, cascade targets and batch errors
    settings-queue.ts       optimistic settings write queue
  test/
    workspace-tree.test.mjs
```

## How the tree is read

`useWorkspaces` returns refs, not snapshots. The plugin runs one grouped query whose `groupBy` returns several keys per workspace (`all`, `project:<key>`, `parent:<key>`, `ind:<indicator>`, `pinned`, `bg`, `kind:<kind>`, `at:<activity time>`). `decodeStructure` turns those groups back into entries, and `buildTree` turns entries into rows. Each row then reads only the fields it renders with `useWorkspace`, so title or branch edits do not rebuild the tree.

## Development

```bash
npm run typecheck
npm test
rg -n "document\.|window\.|localStorage|navigator\.|<[a-z]+[ >]|className=|onClick=" client/
```

## Notes

- Collapse all collapses parent workspaces and closes Older rows; project headers keep their state. Expand all clears both and opens every Older row.
- Activity windows (Active chip, Older folding) use a 5-minute clock so the tree does not rebuild every minute.
- Stale collapse keys are pruned only for hosts that are online and have delivered workspaces. Keys of offline, connecting, or not-yet-loaded hosts are kept. Ref keys are `JSON.stringify([hostId, id])`.
- Settings writes go through `shared/settings-queue.ts`: a module-level queue of updater functions. Each batch is composed onto the newest observed values and saved against that revision; conflicts reload and re-apply. The queue outlives components, so an update queued before an unmount is saved when any plugin surface next renders.
- Children of a hidden background workspace become roots when background workspaces are hidden.
- The default sidebar badge runs one structure query per row. This is fine for hundreds of workspaces.
