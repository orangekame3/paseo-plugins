Default Profile lets you pick one of your host's Agent Profiles as a default for every project. Paseo normally remembers the provider and model you last used in each project, so new agents can start with different settings depending on where you open them. This plugin applies the same profile everywhere instead.

## How it works

When a new agent composer opens, the plugin applies the default profile's provider, model, mode, thinking option, and options to that composer. It does this on the New workspace screen, including each time you change the selected project there, and in new agent drafts inside a workspace. Running agents are never changed.

The default is applied as soon as Paseo has loaded the composer's provider. The plugin sets one field at a time and checks the composer after each step. If it detects that you changed the provider, model, mode, thinking option, or options yourself, before it starts or between its steps, it stops and leaves the rest of the composer as you set it. Picking a profile from the switcher also stops it. After the default has been applied, the plugin does not change that composer again, so later changes are kept.

If a provider refuses an optional field such as a mode or thinking option, the plugin skips that field and applies the rest. A profile option set to null removes the agent's own value. The plugin sends that removal when the key currently has a value. Because the composer reports provider defaults, a removed key does not count against a profile when the switcher shows which profile the composer matches.

## Setup

1. Create one or more profiles in Settings -> Host -> Agent profiles.
2. Open Settings -> Plugins -> Default Profile and choose a default profile.

You can also open this screen from the Command Center with "Configure default profile".

## Settings

- Default profile: the profile to apply. Choose "None (disabled)" to turn automatic applying off.
- Refresh profiles: reloads the profile list after you edit profiles in host settings.
- Auto-apply on New workspace: applies the default on the New workspace screen.
- Auto-apply on new agent drafts: applies the default when you start a new agent in a workspace.
- Show profile switcher in composer: adds a Profile control to new agent and New workspace composers so you can switch to any profile with one selection. The control shows which profile the composer currently matches.

## Data access

The plugin reads the `agentProfiles` list from the host's daemon config. It stores its own preferences on the host, so every client connected to that host shares them. It does not send data anywhere else.

## Limitations

- On mobile, composer items mount only while the composer's overflow sheet is open, so the default is applied when you open that sheet rather than when the composer appears.
- If the default profile is deleted from the host, nothing is applied until you choose another one.
- Two new agent drafts open at the same time on one host share a single automatic apply.
- Paseo's provider list does not include provider default options. An option you change while a provider switch is still in progress cannot be told apart from the defaults the new provider fills in, so it is not detected. Option changes made during the later steps (model, mode, thinking option, and options) are detected and stop the remaining steps.
- The plugin reads provider defaults from the host before applying automatically. If that lookup fails, it still applies, requires only that the provider switch took effect, and accepts any model, mode, or thinking value the new provider selects.
- Change detection compares the composer before and after each step. A change made in the same moment a step completes, to the value that step was setting, cannot be told apart from the step itself.

See the README for installation and development instructions.
