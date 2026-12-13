import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { WorkflowPanel } from "./client/panel";
import { WorkflowTheme } from "./client/theme";
import { AppearanceSettings } from "./client/appearance";
import { IntegrationSettings } from "./client/integrations";
import { AgentToolsSettings } from "./client/agent-tools-settings";
import { WorkflowSettings } from "./client/workflow-settings";
import { ChatWorkflowLauncher } from "./client/chat-launcher";
import { WorktreeSettings } from "./client/worktree-settings";

export default function contribute(client: PluginClientContext) {
  client.addSettingsScreen({
    id: "appearance", title: "Paseo Workflows", icon: "Workflow",
    Component: props => <WorkflowTheme theme={props.theme}>
      <WorkflowSettings hostId={props.host.id} /><WorktreeSettings hostId={props.host.id} />
      <IntegrationSettings /><AgentToolsSettings /><AppearanceSettings />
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
  client.addComposerItem({ id: "run-with-workflow", Component: props =>
    <WorkflowTheme theme={props.theme}><ChatWorkflowLauncher hostId={props.host.id}
      open={(workspaceId, objective) => client.workspaceLayout(workspaceId).open({
        panelId: "workflows", params: { newRun: "1", objective },
      })} /></WorkflowTheme>,
  });
  client.addSlashCommand({ name: "workflow", description: "Run a saved workflow", argumentHint: "task (optional)",
    context: "agent", onSubmit({ workspaceLayout, args }) {
      workspaceLayout.open({ panelId: "workflows", params: { newRun: "1", objective: args } });
    },
  });
  return () => {};
}
