import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isActiveRun, runInput, status } from "../shared/workflow";

const pushCheckpoint = z.object({
  branch: z.string(), sha: z.string(), remoteHash: z.string(),
  fixes: z.number().int().nonnegative().optional(), requiredJobs: z.array(z.string()).optional(),
});
const record = status.extend({
  continuation: z.object({
    graph: z.object({ stack: z.array(z.object({ workflowId: z.string(), nodeId: z.string().nullable(), visits: z.record(z.string(), z.number()), afterCall: z.string().optional() })),
      context: z.string(), feedback: z.string(), transitions: z.number() }).optional(),
    input: runInput,
    definition: z.string(),
    index: z.number().int().nonnegative(),
    phase: z.enum(["workflow", "delivery", "call"]),
    pendingAfter: z.number().int(),
    branch: z.string().optional(),
    tree: z.string().optional(),
    push: pushCheckpoint.optional(),
    pendingPush: pushCheckpoint.optional(),
    pushIndex: z.number().int().optional(),
    graphPush: z.object({ workflowId: z.string(), nodeId: z.string() }).optional(),
    graphReview: z.object({ workflowId: z.string(), sha: z.string() }).optional(),
    graphPrepared: z.boolean().optional(),
    providerRoute: z.enum(["github", "gitlab"]).optional(),
    autoRemoteHash: z.string().optional(),
  }).optional(),
});
export type StoredRun = z.output<typeof record>;

export const retainedRuns = 100;

export function createRunHistory(home = process.env.PASEO_HOME || join(homedir(), ".paseo")) {
  const directory = join(home, "plugin-data", "paseo-workflows");
  const file = join(directory, "runs.json");
  let pending = Promise.resolve();

  return {
    async load() {
      try {
        const contents = await readFile(file, "utf8");
        const entries = z.array(record).parse(JSON.parse(contents));
        const interruptedAt = Date.now();
        return entries.map(entry => isActiveRun(entry) ? {
          ...entry, phase: "cancelled" as const, finishedAt: interruptedAt, step: undefined,
          approvalGateId: undefined, approvalCommit: undefined, approvalBranch: undefined,
          agents: entry.agents.map(agent => agent.phase === "running" || agent.phase === "permission" || agent.phase === "input"
            ? { ...agent, phase: "stopped" as const } : agent),
          canResume: Boolean(entry.continuation),
          messages: [...entry.messages.slice(-99), "The plugin stopped before this run finished."],
          events: [...entry.events.slice(-79), {
            kind: "cancelled" as const, title: "Plugin stopped before this run finished", at: interruptedAt,
          }],
        } : entry);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.error("Could not read Paseo Workflows run history.", error instanceof Error ? error.name : "Unknown error");
        }
        return [];
      }
    },
    save(runs: Iterable<StoredRun>) {
      const next = pending.then(async () => {
        const contents = JSON.stringify(Array.from(runs));
        await mkdir(directory, { mode: 0o700, recursive: true });
        const temporary = join(directory, `runs-${randomUUID()}.tmp`);
        try {
          await writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
          await rename(temporary, file);
        } finally {
          await rm(temporary, { force: true });
        }
      });
      pending = next.catch(() => {
        console.error("Could not save Paseo Workflows run history.");
      });
      return pending;
    },
  };
}
