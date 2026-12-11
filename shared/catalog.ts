import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { workflow, workflowLibrary } from "./builder";

const snapshot = z.object({
  revision: z.string().min(1).max(250),
  values: workflowLibrary.schema,
});
export type CatalogSnapshot = z.output<typeof snapshot>;

export const watchCatalog = defineSubscription({
  name: "catalog.watch",
  input: z.object({ refresh: z.number().int().nonnegative().optional() }),
  event: snapshot,
});

export const saveCatalog = defineRpc({
  name: "catalog.save", input: snapshot, output: snapshot,
});

export const catalogVersions = defineRpc({
  name: "catalog.versions", input: z.object({ workflowId: z.string().min(1) }),
  output: z.object({ versions: z.array(z.object({
    revision: z.string(), savedAt: z.number(), workflow: workflow.nullable(),
  })) }),
});
export const restoreCatalogVersion = defineRpc({
  name: "catalog.restore-version",
  input: z.object({ revision: z.string().min(1), version: z.string().min(1), workflowId: z.string().min(1) }),
  output: snapshot,
});

export const agentToolsSettings = defineSettings({
  id: "agent-tools", scope: "host", version: 1,
  schema: z.object({ enabled: z.boolean().default(true) }),
});

export const workflowRunAgentLabel = "paseo-workflows/run";
