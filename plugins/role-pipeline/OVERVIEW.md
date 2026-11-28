Role Pipeline turns the Agent Profiles configured on your host into a repeatable multi-agent workflow inside a workspace: an Implementer writes the change, a Reviewer & QA agent checks it independently, the two loop on fixes, and the run stops at Ready for Git Ops. Git operations only happen when you hand the approved run to your Git Ops profile yourself.

## How it works

The plugin does not choose models or providers. Each role is mapped to one of the host's Agent Profiles, and every worker agent is started with that profile's provider, model, mode, thinking option, and options.

There are four kinds of runs:

1. QA review (`/qa [focus]`). A Reviewer & QA worker reviews the uncommitted changes in the workspace, runs the relevant checks, and ends its reply with `VERDICT: APPROVE` or `VERDICT: CHANGES_REQUESTED` and its findings.
2. Ship (`/ship <task>`). An Implementer worker implements the task. A Reviewer & QA worker then reviews it. While the reviewer requests changes and fix rounds remain, the plugin sends the findings to the same Implementer, then asks the same reviewer to check again. An approved run stops at Ready for Git Ops.
3. Fix round. From the panel you can run one more fix and review round on a run that ended with changes requested or without a verdict. Live workers from the earlier run are reused; workers that are gone are replaced.
4. Git Ops handoff (`/gitops [instructions]`). Starts a worker with your Git Ops profile, the approved summary, and your instructions. It is told to perform only the Git steps you ask for and never to push or open a pull request unless you ask. Without instructions it is asked to create one local commit.

Every worker prompt except the Git Ops handoff forbids `git commit`, `git push`, creating branches, and opening pull requests. The reviewer is also told not to modify project files. Each prompt includes the branch name, `git status --porcelain`, and `git diff HEAD --shortstat` for the workspace.

The verdict is read from the reviewer's final reply. Only an explicit `VERDICT:` line counts, and the last one wins. A reply without one ends the run as Needs review; it is never treated as an approval.

Only one run is active per workspace at a time. A run holds the workspace from the moment it starts until its last worker has finished its turn, or until the run is cancelled, times out, or fails and its worker is confirmed stopped. Starting another run while one is active is refused with a message, so the plugin never starts a second writer in the same checkout.

When a worker stops for a permission request or input, the run shows Needs attention with a link to that worker. The run still holds the workspace and can still be cancelled. Once you answer the request in Paseo and the worker finishes its turn, the run continues from the same stage. A request that is still open when the stage timeout runs out fails the run.

Cancelling a run and a stage timeout try to stop the worker's running turn by reopening its agent session, then check that the worker no longer has an active turn. When that cannot be confirmed within a few seconds, the run ends but the workspace stays locked: the panel and the sidebar badge show the worker that may still be running, with a link to open it, and new runs in the workspace are refused with a message naming it. The plugin checks the worker every few seconds and when a new run is requested, and frees the workspace as soon as the worker is idle, closed, or archived. Cancel can be pressed again to retry the stop. A run cancelled while a worker is still being created also keeps the workspace locked until the creation finishes; the new worker is then stopped the same way, and the workspace is freed once that stop is confirmed or the creation fails. Plugin shutdown makes one stop attempt per worker and does not wait for confirmation.

A run ends in one of these states: Ready for Git Ops, Changes requested, Needs review, Git Ops done, Failed (an error or a stage timeout), or Cancelled.

## Setup

1. Open Settings, then Agent Profiles, and create a profile for each role you want to use. For example `Implementer`, `Reviewer & QA`, and `Git Ops`.
2. Open Settings, then Plugins, then Role Pipeline, or choose "Configure Role Pipeline" in the Command Center.
3. Leave each role on Auto-detect or pick a profile. The screen shows which profile each role resolves to and warns when a role cannot be resolved.

Auto-detect matches profile ids and names first, then notes, by these keywords. Earlier keywords in each list are stronger:

- Implementer: implementer, implement, coder, builder, dev
- Reviewer & QA: reviewer, review, qa, verifier, audit
- Git Ops: git ops, gitops, git-ops, release

A profile whose id or name matches several roles belongs to the role it matches most strongly, so a profile named "Dev reviewer" is a Reviewer & QA profile and never an Implementer. When the only candidates for a role belong more strongly to another role, or match several roles equally, auto-detect reports the role as ambiguous and asks you to choose the profile in settings. Notes are only used for profiles whose id and name match no role.

A profile chosen explicitly that no longer exists is reported as an error. The plugin does not fall back to another profile in that case.

## Using it

- `/qa [focus]`, `/ship <task>`, and `/gitops [instructions]` in an agent composer start runs for that agent's workspace. The triggering agent's timeline shows a live card with the stages, the verdict, and the findings.
- The Role Pipeline workspace panel shows the current or latest run with the Implement, QA, Fix, and Ready for Git Ops stages, the fix round, elapsed time, the worker agents (press one to open it), the verdict, and the findings. It has inputs to run QA or Ship, buttons to cancel, run a fix round, open a worker that needs attention, and hand off to Git Ops, and a list of the last 10 runs.
- The Pipeline composer pill and "Open Role Pipeline" in the Command Center open the panel. "Run QA review" in the Command Center starts a QA run.
- Each workspace in the sidebar can show a badge with its latest run status. All badges and panels on a host share one live update stream, which is closed while no badge or panel needs it.

## Settings

- Implementer, Reviewer & QA, and Git Ops: Auto-detect or a specific Agent Profile.
- Automatic fix rounds: how many fix rounds Ship runs before stopping, from 0 to 5. The default is 2.
- Stage timeout: minutes each worker turn may take, from 1 to 60. The default is 15. A worker that runs longer is interrupted and the run fails.
- Run workers in the background: hides worker agents from workspace tabs. Off by default so you can watch them.
- Show workspace badges, Show Pipeline button in composer, and Open the panel when a run starts. Display changes apply to every connected client right away.

## Data access

- The plugin reads the host's Agent Profiles from the daemon config. It does not change them.
- It creates worker agents in the workspace with your profiles. Those agents run with the permissions and tools their providers normally have, and they can edit files in the workspace.
- It runs `git rev-parse`, `git status --porcelain`, and `git diff --shortstat` in the workspace directory with a 10 second timeout.
- It reads the latest turn of each reviewer and Git Ops worker's timeline to find the verdict and summary.
- It writes a compact status to the workspace's plugin metadata and appends a card to the triggering agent's timeline. Every text field on the card has a length limit, and the serialized card is checked to be at most 32 KiB before it is written.
- Run history is kept in daemon memory, up to 10 runs per workspace. Settings are stored on the host and shared by every client connected to it.
- Nothing is sent outside the Paseo host except what the worker agents' own providers receive.

## Limitations

- Requires Paseo 0.17.4 or later. Sidebar badges and the composer pill need a client that supports them and are skipped on older clients.
- Run history and workspace locks are cleared when the plugin or daemon restarts. Runs that were active are cancelled, and a worker that was still running is no longer tracked.
- Stopping a worker depends on the provider reopening its session. When it cannot, the workspace stays locked until the worker finishes its turn or you stop it in Paseo.
- Time spent waiting for a permission counts toward the stage timeout.
- The verdict depends on the reviewer following the `VERDICT:` instruction. Replies without it need your review.
