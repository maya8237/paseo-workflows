import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const providerEntry = z.object({
  id: z.string(), kind: z.enum(["agents", "skills", "hooks"]), provider: z.enum(["claude", "codex"]),
  name: z.string(), description: z.string(), source: z.string(), scope: z.enum(["user", "project"]),
  details: z.string(),
});
export type ProviderEntry = z.output<typeof providerEntry>;
export const providerLibraryRead = defineRpc({
  name: "workflow.provider-library.read", input: z.object({ cwd: z.string().trim().max(4096).optional() }),
  output: z.object({ entries: z.array(providerEntry), warnings: z.array(z.string()) }),
});
