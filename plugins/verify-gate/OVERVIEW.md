Verify Gate runs your project's verification command after an agent finishes a turn and posts the result into that agent's timeline as an evidence card. Each workspace in the sidebar shows whether its latest run is verified, failed, or still running, so you can tell which parallel worktrees have passing proof without opening them.

## How it works

When an agent in a workspace completes a turn and the working tree has uncommitted changes, the plugin runs a verification command in the agent's working directory. A card appears in the timeline right away with a Running status and is replaced by the final result when the command ends. The card shows the command, how it was chosen, the duration, the exit code, a git diff summary, and the end of the command's output. The output is expanded on failures and collapsed on passing runs.

Only one command runs per workspace at a time. A new run stops the previous command, waits for it and any processes it started to exit, and marks its card as superseded, so an older run never overwrites a newer result. An automatic run that finds nothing to verify leaves a run in progress alone. Background processes the command leaves running are stopped when it finishes.

The command is chosen in this order:

1. A command typed after `/verify`.
2. The default command from settings.
3. Detection from files in the working directory: `package.json` scripts (`typecheck` and `test` together, then `check`, `test`, or `typecheck`, run with bun, pnpm, or npm based on the lockfile), `pytest` for `pyproject.toml` (through `uv run` when `uv.lock` exists), `cargo test` for `Cargo.toml`, `go test ./...` for `go.mod`, `task check` when a Taskfile defines a `check` task, and `make test` when a Makefile defines a `test` target.

If no command can be chosen, nothing runs.

## Automatic follow-up on failure

Automatic follow-up is off by default. When you turn it on and an automatic run fails or times out, the plugin sends the agent a short prompt that asks it to fix the root cause and run the check again, without skipping or disabling checks. The prompt includes the attempt number, the status, the command, the working directory, the exit code, the diff summary, and up to the last 3,000 characters of output.

A follow-up is sent only when all of these are true:

- The run was started automatically after a turn. Runs from `/verify`, the Verify pill, and the Command Center never send a follow-up.
- The run failed or timed out. Passing runs and runs that could not start do not.
- The run is still the latest one in its workspace and the plugin is still running.
- The agent exists, is not archived or closed, is not already in another turn, and is not waiting for a permission decision.

Follow-ups are counted per agent. The count goes up with each follow-up sent and goes back to zero when a run passes, when you start a turn yourself, when a turn is canceled or fails, or when the agent is archived or closed. When the count reaches the limit, no more prompts are sent until it resets. If any of these resets happens while a failed run is still running or its follow-up is being prepared, that follow-up is dropped, and a follow-up already sent never restores a count that was reset. The run's card shows what happened: a follow-up was sent, the limit was reached, the follow-up was skipped and why, or sending failed.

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
- Ask the agent to fix failed automatic runs: turns automatic follow-up on or off. Off by default.
- Follow-ups per turn: how many follow-ups in a row are sent before the plugin stops, from 1 to 10. The default is 2. Saved with its own Save button.
- Show workspace badges: shows the status under each workspace in the sidebar.
- Show Verify button in composer: shows the Verify pill. Changes apply to every connected client right away.

## Data access

- The plugin runs shell commands on the daemon host with the daemon user's permissions, in the agent's working directory. This includes detected commands and any command you configure or type after `/verify`. Only enable automatic runs for projects whose test commands you trust.
- It reads `package.json`, Taskfile, and Makefile contents and checks for lockfiles to pick a command, and runs `git status --porcelain` and `git diff HEAD --shortstat` for the change check and diff summary.
- With automatic follow-up on, it reads the agent's status, archive state, and pending permissions, and sends the agent a prompt that contains part of the command's output. The retry count per agent is kept only in daemon memory.
- Settings are stored on the host and shared by every client connected to it.
- The last status per workspace is kept in daemon memory and written to the workspace's plugin metadata.
- Cards hold at most the last 4,000 characters of output, with ANSI escape codes removed, and each card is kept under 32 KiB. They live in the daemon's in-memory agent timeline, survive client reconnects, and are cleared when the daemon restarts.
- Nothing is sent outside the Paseo host.

## Limitations

- Requires Paseo 0.17.4 or later. Sidebar badges and the composer pill need a client that supports them and are skipped on older clients.
- Workspace statuses are cleared when the plugin or daemon restarts.
- Detection looks only at the working directory root.
- Commands run without a terminal, so commands that wait for input stop at the timeout.
- Follow-up retry counts are cleared when the plugin or daemon restarts.
- A follow-up starts a new agent turn, which uses provider tokens and can change files. Each completed follow-up turn is verified again like any other turn.
- If a follow-up is accepted but its turn never starts, the next turn you start may be counted as part of the same streak once.

See the README for installation and development instructions.
