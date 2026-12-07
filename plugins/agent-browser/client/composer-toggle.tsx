import { useComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Toggle } from "@getpaseo/plugin/client/ui";
import { AGENT_BROWSER_METADATA_KEY } from "../shared/contracts";

/** Per-agent switch. Off stores `false`; on removes the key so the agent follows the default. */
export function AgentBrowserComposerToggle(_props: PluginComposerItemProps) {
  const composer = useComposer();
  // Mirrors the server's rule: only an explicit `false` opts out.
  const value = composer.agent.metadata[AGENT_BROWSER_METADATA_KEY] !== false;
  return (
    <Toggle
      title="Browser"
      icon="Globe"
      value={value}
      onValueChange={({ value: next }) => composer.setMetadata({ [AGENT_BROWSER_METADATA_KEY]: next ? null : false })}
    />
  );
}
