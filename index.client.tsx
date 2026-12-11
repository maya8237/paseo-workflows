import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { WorkflowPanel } from "./client/panel";
import { WorkflowTheme } from "./client/theme";
import { AppearanceSettings } from "./client/appearance";
import { IntegrationSettings } from "./client/integrations";
import { AgentToolsSettings } from "./client/agent-tools-settings";
import { WorkflowSettings } from "./client/workflow-settings";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: "appearance", title: "Paseo Workflows", icon: "Workflow",
    Component: props => <WorkflowTheme theme={props.theme}>
      <WorkflowSettings hostId={props.host.id} /><IntegrationSettings /><AgentToolsSettings /><AppearanceSettings />
    </WorkflowTheme>,
  });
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
  return () => {};
}
