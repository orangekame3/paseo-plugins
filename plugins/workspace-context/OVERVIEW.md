Workspace Context shows which project, workspace, and Git branch you are working in. A context button appears in the top bar of every workspace, and a context pill appears above each agent's prompt input, beside Tasks and Subagents. Both read like `paseo-plugins / feat-inbox @ feat/inbox`, so you can tell at a glance where a prompt will go before you send it.

## How it works

Each project gets a colored square with its initial. The color is picked from the project name, so the same project always has the same color on every client, and different projects are easy to tell apart. The plugin uses deeper tones on light themes and brighter tones on dark themes.

The label starts with the project name. The workspace name follows when it differs from both the project name and the branch, and the branch follows after `@` when the workspace is on a Git branch. Labels longer than the configured maximum are shortened: the workspace name shrinks first and is dropped when little of it would remain, then the project and branch share the remaining room, with the project keeping the larger part. Hovering the button shows the full context with the working directory.

Pressing the header button or the composer pill opens a popover with the project color and name, the workspace name, the Git branch, the working directory, and the Paseo host name. The popover has a "Configure Workspace Context" button that opens the plugin settings.

The context follows the workspace live. Renaming a workspace or switching branches updates the label in the header and in every composer pill of that workspace. Until an agent's workspace is known, its pill uses the agent's own project and working directory.

## Settings

Open Settings, then Plugins, then Workspace Context, or choose "Configure Workspace Context" in the Command Center.

- Show in workspace header: shows or hides the header button. On by default.
- Show above composer: shows or hides the composer pill. On by default.
- Include workspace name: adds the workspace name when it differs from the project name and the branch. On by default.
- Include branch: adds `@ branch` when the branch is known. On by default.
- Maximum label length: 16 to 80 characters, 48 by default.

The settings screen shows a live preview of the label. Settings are stored per host and shared by every client connected to that host. Changes reach every connected client right away.

## Data access

- The client side subscribes to the workspace and agent lists, loading every page, to add a header button to each workspace and a composer pill to each active agent. It reads each workspace's project name, workspace name and title, Git branch, and directory, and each agent's workspace, working directory, and project placement.
- The popover reads the cached workspace details from the app.
- The daemon side only stores the plugin settings and streams them to clients.
- Nothing is written outside the plugin's settings, and nothing is sent outside the Paseo host.

## Limitations

- Requires Paseo 0.18.0 or later. The header button and composer pill need a client that supports header buttons and composer pills, and are skipped on older clients.
- The header button and composer pill stay hidden until the daemon first reports the settings, so a host without the plugin shows neither.
- Archived, closed, and workspace-less agents get no composer pill.
- Workspaces that are not on a Git branch show no branch.
- Project colors come from a fixed palette of twelve hues, so two projects can share a color.

See the README for installation and development instructions.
