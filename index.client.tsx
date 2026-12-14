import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { WorkflowPanel } from "./client/panel";
import { WorkflowTheme } from "./client/theme";
import { ChatWorkflowLauncher } from "./client/chat-launcher";
import { launchWorkflowPanel } from "./client/workflow-launch";

export default function contribute(client: PluginClientContext) {
  client.addScreen({
    id: "workflow-launcher", title: "Workflows",
    Component: props => <WorkflowTheme theme={props.theme}><WorkflowPanel {...props} /></WorkflowTheme>,
  });
  client.addSidebarHeaderItem({
    id: "workflows",
    title: "Workflows",
    Component: ({ currentScreen, openScreen }) => (
      <SidebarRow label="Workflows" icon="Workflow" active={currentScreen?.screenId === "workflow-launcher"}
        onPress={() => openScreen({ screenId: "workflow-launcher" })} />
    ),
  });
  client.addWorkspacePanel({
    id: "workflows",
    title: "Workflows",
    icon: "Workflow",
    context: "workspace",
    locations: ["workspace", "explorer"],
    Component: props => <WorkflowTheme theme={props.theme}><WorkflowPanel {...props} /></WorkflowTheme>,
  });
  client.addCommandCenterItem({
    id: "open-workflow-builder",
    title: "Open Workflow Builder",
    icon: "Workflow",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "workflows" });
    },
  });
  client.addComposerItem({ id: "run-with-workflow-registrar", Component: props =>
    <ChatWorkflowLauncher hostId={props.host.id} client={client} />,
  });
  client.addSlashCommand({ name: "workflow", description: "Run a saved workflow", argumentHint: "task (optional)",
    context: "agent", onSubmit({ workspaceLayout, args }) {
      launchWorkflowPanel(workspaceLayout, args);
    },
  });
  return () => {};
}
