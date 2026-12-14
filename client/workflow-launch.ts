import { useSyncExternalStore } from "react";
import type { PluginWorkspaceLayout } from "@getpaseo/plugin/client";

export type WorkflowLaunch = { id: number; objective: string };
const pending = new Map<string, WorkflowLaunch>();
const listeners = new Set<() => void>();
let nextId = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function workflowLaunchFor(workspaceId: string) {
  return pending.get(workspaceId);
}

export function consumeWorkflowLaunch(workspaceId: string, id: number) {
  if (pending.get(workspaceId)?.id !== id) return;
  pending.delete(workspaceId);
  for (const listener of listeners) listener();
}

export function useWorkflowLaunch(workspaceId?: string) {
  return useSyncExternalStore(subscribe, () => workflowLaunchFor(workspaceId ?? ""));
}

export function launchWorkflowPanel(layout: Pick<PluginWorkspaceLayout, "workspaceId" | "open">, objective: string) {
  layout.open({ panelId: "workflows" });
  pending.set(layout.workspaceId, { id: ++nextId, objective });
  for (const listener of listeners) listener();
}
