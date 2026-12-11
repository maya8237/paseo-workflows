import type { DeliveryOptions, RunJob } from "../shared/workflow";

export type ChangeRequest = { number: number; label: string; url: string };
export type FailedCheck = { name: string; url: string; diagnostics: () => Promise<string> };
export type CheckWatch = {
  branch: string;
  sha: string;
  request?: ChangeRequest;
  options: DeliveryOptions;
  requiredJobs: Set<string>;
  signal: AbortSignal;
  log: (message: string) => void;
  urls: (kind: "mergeRequestUrl" | "pipelineUrl", url: string) => void;
  updateJobs?: (jobs: RunJob[]) => void;
};

export function jobPhase(state: string, completed = false): RunJob["phase"] {
  switch (state) {
    case "success": return "succeeded";
    case "failed":
    case "failure":
    case "timed_out": return "failed";
    case "in_progress":
    case "running": return "running";
    case "skipped": return "skipped";
    case "canceled":
    case "cancelled": return "cancelled";
    case "action_required":
    case "manual": return "blocked";
    default: return completed ? "blocked" : "queued";
  }
}

export const withoutForgeTokens = { GITLAB_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_TOKEN: undefined };

export function remoteProject(remote: string) {
  const scp = remote.match(/^(?:[^@/:]+@)?([^/:]+):([^/].+)$/);
  let url: URL;
  try {
    url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : remote);
  } catch {
    throw new Error("Use an HTTPS or SSH Git remote.");
  }
  if (!["https:", "ssh:"].includes(url.protocol) || url.search || url.hash) {
    throw new Error("Use an HTTPS or SSH Git remote.");
  }
  const project = decodeURIComponent(url.pathname.slice(1)).replace(/\.git$/, "");
  if (project.split("/").length < 2) throw new Error("The remote must include an owner and repository.");
  const host = url.protocol === "https:" ? url.host : url.hostname;
  return { host: host.toLowerCase(), project };
}

export async function readLogTail(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let tail = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return (tail + decoder.decode()).slice(-6000);
      tail = (tail + decoder.decode(chunk.value, { stream: true })).slice(-6000);
    }
  } finally {
    await reader.cancel();
  }
}
