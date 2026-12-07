# Workspace Tree

Workspace Tree shows which workspaces were started from which in the Paseo sidebar. When an agent in one workspace creates more workspaces, those child workspaces appear nested under their parent instead of in a flat list.

## How it works

Paseo records the parent workspace of each workspace that an agent creates. The plugin reads that record from the app's workspace state and draws it in two places:

- A sidebar view named Workspace Tree. It groups root workspaces by project and nests each child under its parent.
- A badge on each row of the default sidebar. It names the parent of a child workspace and counts the children of a parent workspace.

The plugin runs only in the Paseo app. It has no daemon code.

## Setup

- Requires Paseo 0.18.0 or later on both the app and the daemon.
- After the plugin is installed, select Workspace Tree under Settings > Sidebar > Sidebar view. Installing the plugin does not change the sidebar view.
- The default sidebar badge can be turned on or off from the sidebar's Show menu and from the plugin settings.

## Sidebar view

- Root workspaces are grouped under a header for each project. Each project section is separated by whitespace and a thin line, and its header shows a colored two-letter project monogram, the project name, the number of root and total workspaces, the host name if enabled, and a button that opens the project to create a new workspace.
- Child workspaces are nested under their parent, also when the child belongs to a different project. A child from another project shows that project's monogram and name on a small line above its title. Pinned and search rows show the same line.
- When the parent of a workspace is archived, the workspace is shown as a root in its own project and marked as archived.
- Pinned workspaces are also listed in a Pinned section at the top. They stay in the tree below.
- Projects and parent workspaces can be collapsed. A collapsed parent shows how many workspaces it hides and the most urgent status among them. A collapsed project or parent is marked when it contains the open workspace.
- Only workspaces that need attention or are active show a status dot: needs input and attention in the warning color, failed in the danger color, and running in the accent color. Settled workspaces show no dot.
- Rows can also show the status label, the branch with a workspace kind icon (worktree, checkout, or directory), the diff stat of uncommitted changes, up to two labels, a pin mark, and the time since the last prompt. Relative times refresh every minute. A workspace that is being archived is dimmed and shows "Archiving…".
- Agent role pills show which agents work in a workspace, such as Orchestrator, Implementer, Reviewer, or Git Ops, with a dot for running agents and an Approval or Error tag for agents that wait for permission or failed. By default only working or waiting agents are shown. Tapping a pill opens that agent. The role comes from the agent's `role` label, else from its model or title, else from its provider name.
- Row actions pin, unpin, or archive a workspace. On desktop they appear when the pointer is over a row. On touch screens they appear on the open workspace or after a long press. Archiving needs a second press within four seconds to confirm.
- Row actions also apply to every descendant of the workspace: children, grandchildren, and so on, whether the row is in the tree, the Pinned section, or the search results, and also when a quick filter hides some descendants or a parent is collapsed. When background workspaces are hidden, background descendants and their children are left alone.
  - Pin and unpin change the workspace and every descendant that is not already pinned or unpinned.
  - Archive archives the deepest descendants first and the workspace last, one at a time. While the second press is pending, a count such as "+2" next to the confirm button shows how many descendants are archived too. Screen reader labels of the buttons also name the count, for example "Archive workspace and 2 child workspaces".
  - If some workspaces fail, the rest are still processed, and one message names how many failed and the first reason, for example "Could not archive 2 of 3 workspaces: …".
- The filter field matches workspace titles, names, branches, and project names. While it is in use, matches are listed flat with the name of their parent, and folded older workspaces are included.
- Quick filter chips below the filter field narrow the tree. Each chip shows a live count:
  - All: every shown workspace.
  - Active: workspaces that are running, need input or attention, failed, are pinned, are open, or had activity in the last 24 hours.
  - Attention: workspaces that need input or attention, or failed.
  - Worktrees: worktree workspaces.
- With a chip other than All, matching workspaces stay under their project with their parent workspaces as context. Context rows and the open workspace are kept even when they do not match, and context rows are dimmed. Collapsed projects and parents open so that every match is visible; their saved collapse state returns with All. The selected chip is saved with the settings.
- Older workspaces are folded. A root workspace and its descendants move under an Older (N) row at the end of their project when every workspace in that tree had no activity for longer than the configured number of days and none of them is pinned, open, running, waiting for input, needing attention, or failed. Activity is the last prompt, else the last status change, else creation. Workspaces with no known activity time are never folded.
- Older rows start closed and open per project. A project whose root workspaces are all older still shows its header and Older row. Folding is off while a search or a quick filter other than All is in use.
- Expand all clears every collapsed project and workspace and opens every Older row. Collapse all collapses every parent workspace and closes every Older row.
- Indentation stops growing after four levels. Parent cycles are broken so that every workspace is shown once.

## Default sidebar badge

- A child workspace shows its parent's title, shortened, or "Archived parent".
- A parent workspace shows its number of direct children, for example "7 sub", and the most urgent status among all its descendants, for example "7 sub · 1 input". The badge tone is danger for failed, warning for needs input or attention, and info for running.
- A workspace that is both shows both, for example "↳ Parent · 3 sub".
- Workspaces with no parent and no children show no badge.

## Settings

Settings are stored on each device.

- Sort order: recent activity, creation time, or name. Applies to roots and to children under each parent.
- Fold older workspaces: never, after 1 day, after 3 days, or after 7 days. The default is 3 days.
- Show branch names.
- Show empty projects.
- Show background workspaces.
- Row details: status label, diff stat, relative time, labels, workspace kind, and row actions can each be turned off.
- Show host: when several hosts are configured, always, or never.
- Show agent roles: working or waiting agents, all open agents, or never.
- Show hierarchy badges in the default sidebar.
- The collapsed projects and workspaces, the open Older rows, and the selected quick filter are saved with the settings. A settings action closes every Older row.

## Data and permissions

The plugin reads workspace, agent, project, and host state that the Paseo app already has. Row actions pin, unpin, and archive workspaces through the Paseo API of the host that owns the workspace. The plugin does not send data anywhere else, run commands, or read files.

## Limits

- Parent links come from the host that owns the workspace. A workspace created outside a Paseo agent has no parent.
- A parent that is archived or not loaded in the app cannot be named.
