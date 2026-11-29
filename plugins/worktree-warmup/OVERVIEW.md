Worktree Warmup prepares new git worktrees so agents can start working right away. When Paseo creates a worktree, the plugin copies ignored local files such as `.env`, `.envrc`, and `.npmrc` from the main checkout into the new worktree. It can also run a setup command, such as installing dependencies, after the files are in place. Each workspace in the sidebar shows whether its worktree is warming, warmed, partially warmed, or failed.

## How it works

The plugin listens for Paseo's `worktree.create.after` hook. When it fires, the plugin:

1. Copies files that match your copy patterns from the source checkout into the new worktree. This happens inside the hook, before the first agent turn, so the files are ready when the agent starts.
2. Resolves a setup command if one is enabled, and runs it in the worktree root. By default the command runs in the background so the worktree opens right away. You can choose to wait for it instead.
3. Records the result for the worktree and shows it on the workspace's sidebar badge and in the Worktree Warmup panel. When the workspace for the worktree is created, the plugin links the result to it and writes a compact status into the workspace's plugin metadata.

Only one warmup runs per worktree at a time. Starting a new one stops the setup command in flight, waits for it and any processes it started to exit, and then begins.

### File copying

- Patterns are paths relative to the checkout root, such as `.env` or `apps/web/.env.local`. A `*` wildcard is allowed in the last part of a pattern, such as `.env.*` or `config/*.local.json`. A wildcard pattern lists only that one directory. Folders are never searched recursively, so `node_modules` and similar folders are never walked.
- Patterns with `..`, absolute paths, home paths, backslashes, or any `.git` part are rejected.
- Exclude patterns without a `/` match the file name in any folder. Exclude patterns with a `/` match the full path.
- Symlinks are skipped. A file is also skipped when any folder on its path is a symlink, in either the source checkout or the worktree. The check is made by the operating system when the file is opened, so a folder that is replaced with a symlink during the copy is also refused. On macOS this uses `O_NOFOLLOW_ANY`, and on Linux each folder is opened in turn without following symlinks.
- Root-level files such as `.env`, `.envrc`, and `.npmrc` can be copied on every platform.
- A missing folder directly under the worktree root, such as `config` for `config/.env`, is created. On Linux, deeper missing folders are created too. On macOS, a file in a deeper folder, such as `apps/web/.env.local`, is copied only when that folder already exists in the worktree, which is the usual case for folders tracked in git. Otherwise it is listed as skipped.
- On other platforms, files inside folders are read but not written. They are listed as skipped, and only root-level files are copied.
- Files that already exist in the worktree are kept and listed as skipped, unless overwriting is turned on.
- File permissions are preserved. Files larger than the size limit are skipped, and at most 50 files are copied per run.
- Files named by a pattern that do not exist in the source checkout are not reported.

### Setup command

The setup command is off by default. When set to Auto-detect, the plugin picks the first match from the worktree root, in this order:

1. `bun.lock` or `bun.lockb`: `bun install --frozen-lockfile`
2. `pnpm-lock.yaml`: pnpm with `install --frozen-lockfile`
3. `yarn.lock`: `yarn install --frozen-lockfile`
4. `package-lock.json`: `npm ci`
5. `uv.lock`: `uv sync --frozen`
6. `poetry.lock`: `poetry install --no-interaction`
7. `Cargo.lock`: `cargo fetch`
8. `go.sum`: `go mod download`

When set to Custom, your command runs through the shell. The command is stopped at the timeout, together with every process it started.

## Warming up a worktree yourself

- Open the Worktree Warmup panel in a workspace and press "Warm up now". This copies files and runs the setup command if one is enabled. "Run setup only" runs just the setup command. "Cancel" stops a running setup command.
- Type `/warmup` in a workspace, or `/warmup setup` to also run the setup command. When the setup mode is off, `/warmup setup` uses the detected command.
- Choose "Warm up worktree" or "Open Worktree Warmup" in the Command Center.

Manual runs work on worktrees that existed before the plugin was installed. The plugin finds the main checkout with `git worktree list --porcelain`. A workspace that is not a linked worktree has no separate checkout to copy from, so copying is refused there, but "Run setup only" still works.

## Settings

Open Settings, then Plugins, then Worktree Warmup, or choose "Configure Worktree Warmup" in the Command Center.

- Warm up new worktrees: turns the automatic run on worktree creation on or off.
- Copy local files from the source checkout: turns file copying on or off.
- Copy patterns and exclude patterns: one pattern per line, up to 50 each. The defaults copy `.env`, `.env.local`, `.env.development.local`, `.envrc`, `.npmrc`, `.tool-versions`, and `.mise.toml`, and exclude `.env.example`, `.env.sample`, and `.env.template`.
- Overwrite existing files: off by default.
- Maximum file size: from 1 to 10240 KB. The default is 1024 KB.
- Setup command: Off, Auto-detect, or Custom, with a custom command of up to 2,000 characters.
- Timeout: from 5 to 1800 seconds. The default is 180.
- Wait for the setup command: delays worktree creation until the command ends. Off by default.
- Show workspace badges: shows the status under each workspace in the sidebar. Changes apply to every connected client right away.

Pattern, size, command, and timeout changes are saved with the Save button. Restore defaults resets every setting.

## Data access

- The plugin reads local files from the source checkout that match your copy patterns and copies them directly into new worktrees on the daemon host. These files often hold secrets such as API keys. The plugin does not store their contents in its settings, in workspace metadata, or in warmup results.
- It runs `git rev-parse --show-toplevel` and `git worktree list --porcelain` to find the main checkout for manual runs, and checks the worktree root for lockfiles.
- Setup commands run only when you enable them, on the daemon host with the daemon user's permissions, in the worktree root. A setup command can read the files that were just copied, including secrets, and package managers usually contact external package registries or other network services. Only enable setup commands for repositories whose install scripts you trust.
- Anything a setup command prints to standard output or standard error, up to the last 4,000 characters, is kept in daemon memory and sent to connected Paseo clients, where it is shown in the Worktree Warmup panel. If a command prints a secret, that secret is part of the output.
- Warmup results are kept in daemon memory and sent to connected Paseo clients. They include the status, the source checkout and worktree paths, the branch, the names and byte sizes of copied files, the names of skipped files and why they were skipped, error messages, and the setup output tail.
- A compact status, with counts but no file names or output, is written to the workspace's plugin metadata.
- Settings are stored on the host and shared by every client connected to it.
- The plugin itself does not send data anywhere other than the Paseo host and its connected clients. Setup commands you enable can.

## Limitations

- Requires Paseo 0.17.4 or later. Sidebar badges need a client that supports them and are skipped on older clients.
- Warmup results are cleared when the plugin or daemon restarts. Workspace metadata keeps the last compact status.
- Wildcards match within one folder only. Recursive patterns such as `**/.env` are not supported.
- On macOS, the plugin does not create folders more than one level below the worktree root. On platforms other than macOS and Linux, it copies only root-level files.
- Setup commands run without a terminal, so commands that wait for input stop at the timeout.
- Setup detection looks only at the worktree root.
