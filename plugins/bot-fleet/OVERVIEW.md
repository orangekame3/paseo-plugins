Bot Fleet shows every agent on a host as a small bot whose face and color follow its state, so you can see at a glance which agents need you while many run in parallel across projects. Agents are always ordered by what needs you first: pending permissions and attention requests, then errors, then working agents, then idle ones.

## What it adds

- Sidebar: a Bot Fleet row with the number of agents that need you, followed by the agents that need you most. Press an agent to open a quick view with its state, workspace, and any pending permission, with Approve and Deny buttons.
- Workspace rows: a badge with the most urgent status among that workspace's agents. Approval or Attention when an agent needs you, Error when one failed, Working while one runs, and Ready when all are idle.
- Bot Fleet screen: live counts for Needs you, Errors, Working, and Idle, filter chips, and one card per agent. Each card shows the agent's title, its role, its provider and model, its project, workspace, and branch, and any pending permission. Open agent jumps to the agent.
- Command Center: "Open Bot Fleet" opens the screen from anywhere.

## Roles

The role shown on each bot is the name of the host's Agent Profile that matches the agent's provider and model, with the mode used as a tie-breaker. Agents that match no profile show their provider name. Create or rename profiles in Settings -> Host -> Agent profiles.

## Permissions

Each approval card, in the sidebar quick view and on the Bot Fleet screen, shows:

- What the agent says it wants to do, when the tool call includes a description.
- A short list of steps read from a shell command, such as creating a directory, writing a file, or installing packages. Heredoc bodies are left out of the steps.
- Cues for actions it can see in the command or tool: Deletes files, Git push / remote, Subshell / eval, Network, Installs packages, and Writes files. A card with no cues is not marked safe, because a command can hide side effects in scripts it runs.
- The working directory, when the request includes one.
- A short preview of the raw command, path, or tool input, with Show full command to read all of it.
- Why it asked, when the provider explains why the request needs approval.

The plugin never answers a permission request on its own. It sends a response only when you press Approve or Deny, and it uses the action the request offers for that choice when there is one. Questions that need a typed answer are left to the agent view.

## Settings

Open Settings -> Plugins -> Bot Fleet -> Display.

- Show bots in sidebar: lists agents under the Bot Fleet row.
- Sidebar bots: how many agents to list, from none to 8.
- Hide idle bots in sidebar: lists only agents that need you, failed, or are working.
- Show workspace status badges: turns the workspace row badge on or off.
- Include background agents: also tracks helper agents that Paseo hides from tabs and lists.

## Data access

The plugin reads the active agents, their pending permission requests, the workspace list, and the configured `agentProfiles` from the selected Paseo host. It sends a permission response to that host only when you press Approve or Deny. It stores its display settings on the host, so every client connected to that host shares them. It does not send data anywhere else.

## Limitations

- Bot Fleet shows one host at a time. Paseo renders the sidebar item once for the currently selected host, so switching hosts switches the fleet shown in the sidebar, the workspace badges, and the Bot Fleet screen.
- Archived and closed agents leave the fleet.
- Agent status updates are live. Workspace names and Agent Profiles refresh once a minute while Bot Fleet is shown.

See the README for installation and development instructions.
