Verify Gate runs your project's verification command after an agent finishes a turn and posts the result into that agent's timeline as an evidence card. Each workspace in the sidebar shows whether its latest run is verified, failed, or still running, so you can tell which parallel worktrees have passing proof without opening them.

## How it works

When an agent in a workspace completes a turn and the working tree has uncommitted changes, the plugin runs a verification command in the agent's working directory. A card appears in the timeline right away with a Running status and is replaced by the final result when the command ends. The card shows the command, how it was chosen, the duration, the exit code, a git diff summary, and the end of the command's output. The output is expanded on failures and collapsed on passing runs.

Only one command runs per workspace at a time. A new run stops the previous command, waits for it and any processes it started to exit, and marks its card as superseded, so an older run never overwrites a newer result. An automatic run that finds nothing to verify leaves a run in progress alone. Background processes the command leaves running are stopped when it finishes.

The command is chosen in this order:

1. A command typed after `/verify`.
2. The default command from settings.
3. Detection from files in the working directory: `package.json` scripts (`typecheck` and `test` together, then `check`, `test`, or `typecheck`, run with bun, pnpm, or npm based on the lockfile), `pytest` for `pyproject.toml` (through `uv run` when `uv.lock` exists), `cargo test` for `Cargo.toml`, `go test ./...` for `go.mod`, `task check` when a Taskfile defines a `check` task, and `make test` when a Makefile defines a `test` target.

If no command can be chosen, nothing runs.

## Running a check yourself

- Type `/verify` in an agent's composer, or `/verify <command>` to run a specific command once.
- Press the Verify pill in the agent's composer.
- Choose "Run verification gate" in the Command Center. From a workspace without a selected agent, only the sidebar badge is updated.

Manual runs ignore the uncommitted changes requirement.

## Settings

Open Settings, then Plugins, then Verify Gate, or choose "Configure Verify Gate" in the Command Center.

- Default command: the command to run instead of detection, up to 2,000 characters. Changes to this field and the timeout are saved with the Save button.
- Timeout: seconds before the command is stopped, from 5 to 1800. The default is 120. On timeout the command's whole process group is stopped, forcefully after 3 seconds if needed.
- Run when an agent finishes a turn: turns automatic runs on or off.
- Only when there are uncommitted changes: skips automatic runs on clean trees and outside git repositories.
- Skip background agents: no automatic runs for hidden helper agents.
- Show workspace badges: shows the status under each workspace in the sidebar.
- Show Verify button in composer: shows the Verify pill. Changes apply to every connected client right away.

## Data access

- The plugin runs shell commands on the daemon host with the daemon user's permissions, in the agent's working directory. This includes detected commands and any command you configure or type after `/verify`. Only enable automatic runs for projects whose test commands you trust.
- It reads `package.json`, Taskfile, and Makefile contents and checks for lockfiles to pick a command, and runs `git status --porcelain` and `git diff HEAD --shortstat` for the change check and diff summary.
- Settings are stored on the host and shared by every client connected to it.
- The last status per workspace is kept in daemon memory and written to the workspace's plugin metadata.
- Cards hold at most the last 4,000 characters of output, with ANSI escape codes removed, and each card is kept under 32 KiB. They live in the daemon's in-memory agent timeline, survive client reconnects, and are cleared when the daemon restarts.
- Nothing is sent outside the Paseo host.

## Limitations

- Requires Paseo 0.17.4 or later. Sidebar badges and the composer pill need a client that supports them and are skipped on older clients.
- Workspace statuses are cleared when the plugin or daemon restarts.
- Detection looks only at the working directory root.
- Commands run without a terminal, so commands that wait for input stop at the timeout.

See the README for installation and development instructions.
