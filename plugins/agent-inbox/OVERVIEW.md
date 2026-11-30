Agent Inbox collects everything your agents need from you into one inbox in the Paseo sidebar: permission requests waiting for approval, questions, failed turns, and finished turns waiting for you to check the result. The most urgent items sit on top, so you can see at a glance what needs you while many agents run in parallel.

## What it adds

- Sidebar: an Inbox row with the number of unread items. The badge color follows the most urgent unread item: warning for approvals and questions, danger for errors, and success for finished turns. Below it, the most urgent unread items each get a row with the agent's title and workspace and a short label: Approve, Question, Error, or Done. Press a row to open a quick view with the full message, question, error, or permission details, Approve and Deny buttons for permission requests, Mark read, and Open in Inbox.
- Inbox screen: live counts for approvals, questions, errors, and completed turns, filter chips for Unread, Approvals, Questions, Completed, Errors, and Read, and Mark all read, Clear read, and Refresh actions. Each card shows the agent's title, its project, workspace, and branch, when the item arrived, and a preview of the message. Cards have Open Agent, Approve and Deny for permission requests, Mark read, and Dismiss.
- Command Center: "Open Agent Inbox" opens the screen from anywhere.

## How items are found

- Approvals: each pending permission request that is not a question. The item leaves the inbox when the request is answered, from the inbox or anywhere else.
- Questions: structured question requests, and finished turns whose final assistant message ends by asking you something. Detection reads the last few lines of the message in English and Japanese, such as a closing question mark, "should I", "would you like", "please confirm", "which option", "よろしいですか", "どうしますか", "教えてください", and "ご確認ください". Code blocks, inline code, and URLs are ignored first, so a `?` inside them does not count. Polite closings such as "let me know if you have any questions" do not count either.
- Errors: turns that fail, with the error message.
- Completed: turns that finish normally, with a short preview of the final assistant message.

Subagents, agents started by another agent, are left out by default: their parent agent reads and answers them. Items from subagents are still recorded, so turning on Include subagents shows them.

When an agent starts a new turn, its earlier questions, errors, and completions are marked read, because you or a workflow already resumed it. Pending permission requests stay unread until they are answered. Archiving or closing an agent removes its items.

When the inbox first connects, and when you press Refresh, it reads the host's live agent list to pick up pending permissions, agents in an error state, and agents that need attention. Items you already dismissed or read are not brought back.

## Settings

Open Settings -> Plugins -> Agent Inbox -> Display.

- Show items in sidebar: lists unread items under the Inbox row.
- Sidebar items: how many items to list, from none to 10.
- Approvals, Questions, Completed, and Errors: show or hide each category. Hidden categories are still recorded, so turning one back on shows its items.
- Include background agents: also shows items from helper agents that Paseo hides from tabs and lists.
- Include subagents: also shows items from subagents managed by a parent agent. Off by default.

## Data access

The plugin runs on the Paseo host. It observes agent turns, permission requests, and archive and close events, and reads the latest turn of an agent's timeline when a turn finishes. It reads the host's agent list to sync. It keeps inbox items, including message previews of up to 4,000 characters, in `plugin-data/agent-inbox/state.json` inside the Paseo home directory on the host. It sends a permission response only when you press Approve or Deny. It stores its display settings on the host, so every client connected to that host shares them. It does not send data anywhere else.

## Limitations

- The inbox shows one host at a time, the host selected in the sidebar.
- Question detection is a heuristic. A reply that asks something without a question mark or a known phrase is recorded as completed.
- Questions that need a typed answer are answered in the agent view.
- The inbox keeps up to 300 items. The oldest read items are removed first.
- Requires Paseo 0.17.4 or later.

See the README for installation and development instructions.
