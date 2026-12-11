import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isActiveRun, status, type Status } from "../shared/workflow";

export const retainedRuns = 100;

export function createRunHistory(home = process.env.PASEO_HOME || join(homedir(), ".paseo")) {
  const directory = join(home, "plugin-data", "paseo-workflows");
  const file = join(directory, "runs.json");
  let pending = Promise.resolve();

  return {
    async load() {
      try {
        const contents = await readFile(file, "utf8");
        const entries = z.array(status).parse(JSON.parse(contents));
        const interruptedAt = Date.now();
        return entries.map(entry => isActiveRun(entry) ? {
          ...entry, phase: "cancelled" as const, finishedAt: interruptedAt, step: undefined,
          agents: entry.agents.map(agent => agent.phase === "running" || agent.phase === "permission"
            ? { ...agent, phase: "stopped" as const } : agent),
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
    save(runs: Iterable<Status>) {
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
