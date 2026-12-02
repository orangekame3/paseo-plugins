GHQ Projects lets you find any repository that `ghq` manages on your Paseo host and, in one step, register it as a Paseo project or start a workspace from it. It is built for people who keep every clone under a ghq root and do not want to browse for folders each time.

## What it adds

- GHQ Projects screen: opened from the sidebar row or from "Open GHQ Projects" in the Command Center. It lists every ghq repository with incremental search, filter tabs for All, Unregistered, and Registered, a repository count, and Refresh. Each row shows the repository name, its owner and host, a Registered badge, and how many active workspaces the project has. Each row has three actions:
  - Worktree: creates a workspace on a new Git worktree of the repository and opens it.
  - Local: creates a workspace on the repository folder itself and opens it.
  - Register: adds the repository as a Paseo project without creating a workspace. Shown only for unregistered repositories.
- New workspace screen: a GHQ field that searches ghq repositories as you type. Picking one registers it as a Paseo project, so it appears in the Project picker right away, and a toast tells you so. Plugins cannot change the Project picker themselves, so the field registers the project and you select it. You can instead configure the field to create a workspace directly.
- Settings: a GHQ tab under the plugin's settings.

## How search works

Search is case-insensitive. Type several words to narrow the list: every word must match the repository name, owner, host, or path. An exact name ranks first, then names that start with the query, `owner/name` matches, other substrings, and finally fuzzy matches where the letters appear in order, such as `pplg` for `paseo-plugins`. Equal matches list registered repositories first, then shorter paths, then alphabetical order.

## Setup

- Install `ghq` on the Paseo host. The plugin finds it on PATH and in common locations: Nix profiles, Homebrew, `/usr/local/bin`, and `~/go/bin`. If yours is elsewhere, set GHQ path in Settings.
- Registering a project uses the `paseo` command-line tool on the host, because plugins cannot create projects directly. The plugin finds it on PATH, inside the Paseo app bundle on macOS, in Homebrew and `/usr/local/bin`, and in `~/.local/bin`.
- Supported on macOS and Linux. Windows paths are parsed, but Windows has not been tested.
- Requires Paseo 0.17.4 or later.

## Settings

Open Settings -> Plugins -> GHQ Projects -> GHQ.

- GHQ path: the full path to the ghq executable. Leave empty to detect it.
- Show the GHQ field: shows or hides the GHQ field on the New workspace screen.
- When a repository is picked: Register as a project (default) or Create a workspace.
- Default isolation: Worktree (default) or Local. Used when the GHQ field creates a workspace directly.

## Data access

The plugin runs `ghq root --all` and `ghq list --full-path` on the host, with a 10 second limit, and keeps the result for 15 seconds. Refresh runs them again. It reads the host's Paseo project and workspace lists to show registration and workspace counts. Register runs `paseo project create --json <path>` against the same Paseo home. Worktree and Local create workspaces through Paseo itself. Settings are stored on the host and shared by its clients. The plugin does not send data anywhere else.

## Limitations

- Repositories are listed from one host at a time, the host selected in Paseo.
- The New workspace field cannot switch the Project picker; after registering, select the project in the picker.
- Registration needs the `paseo` command-line tool on the host.
- Workspace counts include only workspaces that are not being archived.
