import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { agentConfig } from "./builder";

const workspace = z.object({ workspaceId: z.string().min(1) });
const runAgent = z.object({
  id: z.string(), name: z.string(), workflowId: z.string(), step: z.string(),
  phase: z.enum(["running", "permission", "finished", "failed", "stopped"]),
});
export type RunAgent = z.infer<typeof runAgent>;
const status = z.object({
  phase: z.enum(["idle", "running", "stopping", "succeeded", "failed", "cancelled"]),
  messages: z.array(z.string()),
  mergeRequestUrl: z.string().optional(),
  pipelineUrl: z.string().optional(),
  checkout: z.string().optional(),
  step: z.string().optional(),
  workflowId: z.string().optional(),
  activeWorkflowId: z.string().optional(),
  agents: z.array(runAgent).optional(),
});
export type Status = z.infer<typeof status>;

export const runInput = workspace.extend({
  workflowId: z.string().min(1).max(80),
  objective: z.string().trim().max(16000),
  title: z.string().trim().max(250),
  remote: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/),
  jobs: z.array(z.string().min(1)).max(200),
  waitMinutes: z.number().int().min(1).max(1440),
  agentOverrides: z.array(agentConfig).max(100).optional(),
});
export type RunInput = z.infer<typeof runInput>;
export type DeliveryOptions = Pick<RunInput, "title" | "remote" | "jobs" | "waitMinutes"> & {
  commit: boolean;
  push: boolean;
  mergeRequest: boolean;
  branchFromDefault: boolean;
  watch: boolean;
  repair: boolean;
  review: boolean;
  maxFixes: number;
};

export const start = defineRpc({ name: "workflow.start", input: runInput, output: status });
export const read = defineRpc({ name: "workflow.read", input: workspace, output: status });
export const stop = defineRpc({ name: "workflow.stop", input: workspace, output: status });
