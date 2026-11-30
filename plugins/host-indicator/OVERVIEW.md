Host Indicator shows which Paseo server each workspace runs on. A host badge appears under every workspace title in the sidebar, a host button appears in the top right of every workspace header, and a host pill appears above each agent's prompt input, beside Tasks and Subagents. When you connect several hosts to one app, you can tell at a glance whether a workspace runs on your laptop, a desktop, or a remote machine.

## How it works

The plugin runs on each daemon and reports that machine's hostname, operating system, CPU architecture, and user name. The badge, the header button, and the composer pill use a display label: the label you configure for that host, or the hostname when no label is set.

Pressing the header button or the composer pill opens a popover with the host label, hostname, system, user, the Paseo host name configured in the app, and the current workspace's name and directory. The popover has a button that opens the plugin settings.

Settings changes reach every connected client right away. The daemon pushes the new values to the header buttons and composer pills, and sidebar badges read the settings directly.

## Settings

Open Settings, then Plugins, then Host Indicator, or choose "Configure Host Indicator" in the Command Center.

- Display label: up to 48 characters. Leave it empty to use the hostname. Saved with the Save button.
- Icon: one of Server, Laptop, Monitor, Cloud, Cpu, Terminal, Container, or HardDrive.
- Sidebar badge tone: info, success, warning, danger, or muted.
- Show in workspace header: shows or hides the header button.
- Show in sidebar workspace rows: shows or hides the sidebar badge. The sidebar's Show menu also has a Host toggle.
- Show above composer: shows or hides the host pill above each agent's prompt input.

The settings screen shows a live preview of the badge and the detected host details.

Settings are stored per host. Each daemon keeps its own label, icon, and tone, and every client connected to that daemon sees the same values. Install the plugin on each host you want to label.

## Data access

- The daemon side reads the hostname, platform, architecture, and current user name from the operating system. If the user name cannot be read, it is left empty.
- The client side reads the cached workspace name and directory to show them in the popover, and subscribes to the workspace and agent lists, loading every page, to add a header button to each workspace and a composer pill to each agent.
- Nothing is written outside the plugin's settings, and nothing is sent outside the Paseo host.

## Limitations

- Requires Paseo 0.18.0 or later. The sidebar badge, header button, and composer pill need a client that supports workspace row badges, header buttons, and composer pills, and are skipped on older clients.
- A host without the plugin shows no badge or button.
- The header button and composer pill stay hidden until the daemon first reports its identity.
- Agents that do not belong to a workspace get no composer pill.
- Hostname changes appear after the app refetches host details, for example when the settings screen or popover opens again.

See the README for installation and development instructions.
