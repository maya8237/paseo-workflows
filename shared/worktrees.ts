import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const worktreeSettings = defineSettings({
  id: "worktrees", scope: "host", version: 1,
  schema: z.object({
    globalDirectory: z.string().trim().max(4096).default(""),
    projects: z.array(z.object({ projectId: z.string().min(1).max(512), directory: z.string().trim().min(1).max(4096) })).max(100).default([]),
  }),
});
export type WorktreeSettings = z.infer<typeof worktreeSettings.schema>;
