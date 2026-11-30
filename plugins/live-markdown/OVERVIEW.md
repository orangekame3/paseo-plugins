# Live Markdown

Live Markdown is a file panel for Markdown files. It shows a rendered preview that re-renders when the file changes on disk, so a preview stays current while an agent edits the file from chat. It also has a manual reload button, a pause switch for automatic reloads, and a toggle between the rendered preview and the raw source.

## How it works

The plugin adds a file panel named Live Markdown for files with the `md`, `markdown`, or `mdx` extension. The panel reads the file as text through Paseo and listens for change and delete events on it.

- When the file changes on disk and automatic reload is on, the panel reads the file again after a short delay of about 120 ms. Several writes in quick succession produce one reload.
- While a reload runs, the previous content stays visible, so the preview does not go blank.
- An automatic reload updates the rendered preview in place with the new text.
- The Reload button, and the Retry, Reload now, and Check again buttons, rebuild the preview from scratch, also when the text did not change.
- If the file changes again while a read is running, the panel does not treat the older read as current. With automatic reload paused, the "File changed on disk" bar stays until a later read covers the change.
- When automatic reload is paused, a change on disk shows a "File changed on disk" bar with a "Reload now" button. Turning automatic reload back on reloads the file if a change is waiting.
- If the file is deleted, the panel shows a notice with a "Check again" button. If the file comes back and automatic reload is on, the panel loads it again.
- If a read fails and earlier content exists, the earlier content stays visible under an error bar with a "Retry" button. If no content was loaded yet, the panel shows the error with a "Retry" button.

The plugin runs only in the Paseo app. It has no daemon code.

## Setup

- Open a Markdown file in Paseo and choose the Live Markdown panel for it.
- No settings are required.

## Toolbar

- Preview and Source: switch between the rendered Markdown and the raw text. The source view is selectable and uses a monospace font.
- Auto or Paused: turn automatic reload on or off.
- Reload: read the file again right away and render it again.
- Status: shows "Reloading…" during a read and the time of the last successful read in `HH:MM:SS`. On compact layouts the button labels and the time are hidden, and a small dot shows that a reload is running.

The view mode and the automatic reload switch are saved per tab.

## Data and permissions

The plugin reads only the file shown in the panel, through the Paseo file API. It does not write files, run commands, or send data anywhere.

## Limits

- The preview uses Paseo's built-in Markdown renderer. MDX components, embedded HTML, and Markdown extensions that the renderer does not support are not rendered.
- Pressing Reload rebuilds the preview, which can move the scroll position to the top. Automatic reloads do not rebuild it.
- Change events come from Paseo. How quickly a change is noticed depends on the host.
