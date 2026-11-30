# live-markdown

A client-only Paseo plugin that previews Markdown files and re-renders them when they change on disk. Useful when you keep a `README.md` preview open while an agent edits it from chat.

- **Live Markdown file panel** (`addFilePanel`, id `live-markdown`) for `.md`, `.markdown`, and `.mdx` files.
  - Automatic reload on `file.watch` `changed` events, debounced by 120 ms to coalesce multi-write edits. Automatic reloads keep `renderRevision`, so `<Markdown>` updates its children in place instead of remounting.
  - Manual **Reload** button (and Retry / Reload now / Check again): reads immediately (no debounce) and bumps `renderRevision`, which is the `<Markdown>` `key`, so the renderer is remounted for a genuinely fresh render.
  - **Auto / Paused** switch. While paused, disk changes show a "File changed on disk" banner with **Reload now**; resuming with a pending change reloads immediately.
  - **Preview / Source** toggle. Source is selectable monospace text.
  - Previous content stays visible during reloads and failed reads (inline error banner + Retry). Initial failures show a full error view + Retry.
  - Deleted files (`deleted` event or `PluginFileDeletedError`) show a notice with **Check again**, and recover automatically on a later `changed` event when auto-reload is on.
  - View mode and auto-reload are persisted in `tab.state`.
  - Compact layouts hide button labels and the updated time.

## Layout

```text
live-markdown/
  paseo-plugin.json
  index.client.tsx            registration
  client/
    live-markdown-panel.tsx   file panel: toolbar, banners, preview/source body, watcher + reload logic
  shared/
    live-markdown-state.ts    pure logic: tab preference parsing, document reducer, time formatting
  test/
    live-markdown.test.mjs
```

## How reloads work

`shared/live-markdown-state.ts` holds a reducer with `loadStarted`, `loadSucceeded`, `loadFailed`, `fileDeleted`, and `changeDetected` actions. The panel calls `file.readText()` directly instead of `useFileText` so it controls when reads happen:

- Each read gets a monotonic request ID. Completions from older requests, from before a `deleted` event, or after unmount are ignored.
- The watcher reads the current auto-reload value from a ref, so it is subscribed once per file.
- Every `changed` event bumps `changeGeneration`. A read captures the generation when it starts, and `loadSucceeded` clears `hasPendingChange` only if no change arrived during the read. A change that lands mid-read while paused keeps the banner up.
- Unmount unsubscribes the watcher and clears the debounce timer.

## Development

```bash
npm install
npm run typecheck
npm test
rg -n "document\.|window\.|localStorage|navigator\.|<[a-z]+[ >]|className=|onClick=" client/
```

## Notes

- A manual reload remounts `<Markdown>`, so its scroll position may reset. Automatic reloads do not remount.
- Rendering relies on Paseo's `Markdown` component, so MDX-specific syntax is shown as plain Markdown.
