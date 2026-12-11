import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { workflowLibrary } from "./builder";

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

export const agentToolsSettings = defineSettings({
  id: "agent-tools", scope: "host", version: 1,
  schema: z.object({ enabled: z.boolean().default(true) }),
});

export const workflowRunAgentLabel = "paseo-workflows/run";
