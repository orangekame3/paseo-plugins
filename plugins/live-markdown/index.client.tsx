import type { PluginClientContext } from "@getpaseo/plugin/client";
import { LiveMarkdownPanel } from "./client/live-markdown-panel";

export default function contribute(client: PluginClientContext) {
  const removeFilePanel = client.addFilePanel({
    id: "live-markdown",
    title: "Live Markdown",
    icon: "FileText",
    files: { extensions: ["md", "markdown", "mdx"] },
    Component: LiveMarkdownPanel,
  });
  return () => {
    removeFilePanel();
  };
}
