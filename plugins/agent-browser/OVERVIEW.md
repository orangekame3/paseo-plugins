Agent Browser gives every Paseo agent its own session of the `agent-browser` CLI, so agents running in parallel never share tabs, cookies, or page state. When an agent is archived, its browser session is closed.

## How it works

The plugin uses two Paseo hooks.

### Starting an agent

On `agent.open.before`, which runs when an agent is created, resumed, refreshed, or imported:

1. The plugin reads its settings. When "Isolate a browser session per agent" is off, or the agent's composer has the Browser toggle off, it changes nothing.
2. It derives a session name from the agent ID: `paseo-` followed by the ID, with every character outside `a-z`, `A-Z`, `0-9`, `_`, and `-` replaced by `-`. The same agent always gets the same name.
3. It adds `AGENT_BROWSER_SESSION=<session name>` to the agent's environment. Other environment entries are kept.
4. When "Add usage instructions to the system prompt" is on and the `agent-browser` binary was found on the daemon host, it appends a short block to the agent's system prompt. The block says that `agent-browser` is available, the absolute path of the binary, which session is already set, and the basic workflow: `open`, `snapshot -i`, interact with `@eN` refs, `screenshot`, and `close`. When the binary is not found, no block is added; the session variable is still set. The block is added for that start only and is not saved on the agent.

### Archiving an agent

On `agent.archive.after`, when "Close the session when the agent is archived" is on, the plugin runs `agent-browser --session <session name> close` with a 10 second timeout. A missing CLI, a session that was never opened, or any other error is logged and ignored. Archiving is never blocked.

## Per-agent toggle

Each composer shows a Browser toggle. Turning it off stores `agent-browser.enabled: false` in the agent's plugin metadata, and the agent starts without the session variable or the prompt block. Turning it back on removes the key. The change applies the next time the agent starts or resumes.

## Settings

Open Settings, then Plugins, then Agent Browser.

- CLI status: whether `agent-browser` was found on the daemon host, its path, and the output of `agent-browser --version`. Recheck runs the check again.
- Isolate a browser session per agent: on by default.
- Add usage instructions to the system prompt: on by default.
- Close the session when the agent is archived: on by default.

## Data access

- The plugin looks for an executable named `agent-browser` in the daemon's `PATH`, then in `/opt/homebrew/bin`, `/usr/local/bin`, and `~/.local/bin`. Relative `PATH` entries are resolved to absolute paths.
- It runs `agent-browser --version` when the settings screen asks for the CLI status, and `agent-browser --session <name> close` when an agent is archived. Both run without a shell, with a timeout, as the daemon user.
- It writes one environment variable and, optionally, one system prompt block for each agent it starts. It reads one key from agent metadata.
- The session variable and the prompt block are passed to the coding agent provider configured for the agent, such as Claude, Codex, or Antigravity. What the provider does with its system prompt follows that provider's own data handling.
- The plugin itself sends no data to external servers. Pages that an agent opens with `agent-browser` are fetched by `agent-browser`, not by the plugin.
- Settings are stored on the host and shared by every client connected to it.
- The plugin does not install, update, or configure `agent-browser`, and does not read browser data.

## Limitations

- Requires Paseo 0.18.0 or later and `agent-browser` installed on the daemon host.
- Supported on macOS and Linux daemon hosts where `agent-browser` is installed. Windows is not supported: the binary lookup expects a file named `agent-browser` without an extension.
- Because the plugin uses `agent.open.before`, starting, stopping, or reloading the plugin makes Paseo reopen existing agents before their next prompt.
- Agents only see the session variable after they start or resume. Agents already running when the plugin is installed or a setting changes keep their previous environment.
- The prompt block names the binary path, but an agent whose `PATH` does not include it must call the full path.
- An agent can still pass `--session` to use another session.
- Sessions of agents that are closed but not archived stay open until the agent is archived or `agent-browser close` is run.
