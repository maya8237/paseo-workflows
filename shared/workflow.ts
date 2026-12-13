import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { inputValues } from "./inputs";
import { agentConfig, ifCheck } from "./builder";

const entityId = z.string().min(1).max(512);
const path = z.string().trim().min(1).max(4096);
const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project"), projectId: entityId }),
  z.object({ kind: z.literal("directory"), path }),
  z.object({ kind: z.literal("workspace"), workspaceId: entityId }),
]);
const checkoutMode = z.enum(["worktree", "current"]);
const runAgent = z.object({
  id: z.string(), name: z.string(), workflowId: z.string(), step: z.string(), nodeId: z.string().optional(),
  phase: z.enum(["running", "permission", "input", "finished", "failed", "stopped"]),
  detail: z.string().optional(),
});
export type RunAgent = z.infer<typeof runAgent>;
const runEvent = z.object({
  at: z.number(), title: z.string(), workflow: z.string().optional(),
  kind: z.enum(["step", "milestone", "success", "error", "cancelled"]),
});
export type RunEvent = z.infer<typeof runEvent>;
const jobs = z.object({
  id: z.string(), name: z.string(),
  phase: z.enum(["queued", "running", "succeeded", "failed", "skipped", "cancelled", "blocked"]),
});
export type RunJob = z.infer<typeof jobs>;
export const fetchedReference = z.object({
  workflowId: z.string().max(80).optional(), nodeId: z.string().max(80).optional(),
  source: z.string().trim().min(1).max(100),
  id: z.string().trim().min(1).max(250),
  title: z.string().trim().max(1000).optional(),
  description: z.string().trim().min(1).max(24000),
  url: z.string().url().max(2048).optional(),
});
export type FetchedReference = z.infer<typeof fetchedReference>;
const summary = z.object({
  id: z.uuid(), workflowId: z.string(), workflowName: z.string(), title: z.string(),
  target: z.object({ kind: z.enum(["project", "directory", "workspace"]), label: z.string(), directory: z.string() }),
  startedAt: z.number(), finishedAt: z.number().optional(),
  phase: z.enum(["running", "approval", "agent_input", "agent_stopped", "agent_failed", "stopping", "succeeded", "failed", "cancelled"]),
  step: z.string().optional(),
});
export type RunSummary = z.infer<typeof summary>;
export const runInput = z.object({
  target,
  checkoutMode: checkoutMode.default("worktree"),
  automatic: z.boolean().optional(),
  workflowId: z.string().min(1).max(80),
  parameters: inputValues.optional(),
  objective: z.string().trim().max(16000),
  title: z.string().trim().max(250).default(""),
  remote: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/),
  jobs: z.array(z.string().min(1)).max(200),
  waitMinutes: z.number().int().min(1).max(1440),
  agentOverrides: z.array(agentConfig).max(100).optional(),
});
export type RunInput = z.infer<typeof runInput>;
export const isPausedRun = (run: Pick<RunSummary, "phase">) => run.phase === "agent_input" || run.phase === "agent_stopped" || run.phase === "agent_failed";
export const isActiveRun = (run: Pick<RunSummary, "phase">) => run.phase === "running" || run.phase === "approval" || run.phase === "stopping" || isPausedRun(run);
export const status = summary.extend({
  rerunInput: runInput.optional(),
  references: z.array(fetchedReference).max(20).optional(),
  messages: z.array(z.string()),
  events: z.array(runEvent).default([]),
  jobs: z.array(jobs).default([]),
  mergeRequestUrl: z.string().optional(),
  pipelineUrl: z.string().optional(),
  checkout: z.string().optional(),
  checkoutMode: checkoutMode.optional(),
  activeWorkflowId: z.string().optional(), activeNodeId: z.string().optional(),
  canResume: z.boolean().optional(),
  approvalGateId: z.string().optional(),
  approvalCommit: z.string().optional(),
  approvalBranch: z.string().optional(),
  agents: z.array(runAgent),
});
export type Status = z.infer<typeof status>;

export type DeliveryOptions = Pick<RunInput, "title" | "remote" | "jobs" | "waitMinutes"> & {
  commitMessage: string;
  commit: boolean;
  push: boolean;
  mergeRequest: boolean;
  updateDescription?: boolean;
  branchFromDefault: boolean;
  watch: boolean;
  repair: boolean;
  review: boolean;
  maxFixes: number;
  requirePushApproval?: boolean;
  reviewOnly?: boolean;
  reviewReason?: "push" | "CI repair";
  captureFailures?: boolean;
};

export const start = defineRpc({ name: "workflow.start", input: runInput, output: status });
const executeStepInput = z.object({ workflowId: z.string().min(1).max(80), check: ifCheck, target });
export type ExecuteStepInput = z.infer<typeof executeStepInput>;
export const executeStep = defineRpc({
  name: "workflow.execute-step", input: executeStepInput,
  output: z.object({ passed: z.boolean(), output: z.string() }),
});
export const read = defineRpc({
  name: "workflow.read", input: z.object({ runId: z.uuid().optional() }),
  output: z.object({ runs: z.array(summary), selected: status.nullable() }),
});
export type RunFeed = z.output<typeof read.output>;
export const stop = defineRpc({ name: "workflow.stop", input: z.object({ runId: z.uuid() }), output: status });
export const resume = defineRpc({ name: "workflow.resume", input: stop.input, output: status });
export const approvePush = defineRpc({ name: "workflow.approve-push", input: stop.input.extend({ gateId: z.uuid() }), output: status });
export const requestVerdict = defineRpc({ name: "workflow.request-verdict", input: stop.input, output: status });
