import { z } from "zod";
import type { Workflow } from "./builder";

export const workflowInput = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).optional(),
  required: z.boolean(),
  defaultValue: z.string().max(4000).optional(),
});
export const inputValues = z.record(z.string().regex(/^[a-z0-9-]{1,80}\.[a-z0-9-]{1,80}$/), z.string().max(4000))
  .refine(values => Object.keys(values).length <= 200, "Use at most 200 workflow input values.");
export type InputValues = z.infer<typeof inputValues>;

export function workflowInputFields(workflows: readonly Workflow[]) {
  return [...new Map(workflows.map(workflow => [workflow.id, workflow])).values()].flatMap(workflow =>
    (workflow.inputs ?? []).map(field => ({ ...field, key: `${workflow.id}.${field.id}`, workflowName: workflow.name })));
}

export function resolveWorkflowInputs(workflows: readonly Workflow[], values: InputValues = {}) {
  const resolved: InputValues = {};
  for (const field of workflowInputFields(workflows)) {
    const value = (values[field.key] ?? field.defaultValue ?? "").trim();
    if (field.required && !value) throw new Error(`Enter ${field.name} for ${field.workflowName}.`);
    if (value) resolved[field.key] = value;
  }
  return resolved;
}
