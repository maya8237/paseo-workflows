import type { DeliveryOptions, RunJob } from "../shared/workflow";
import { atlassianServices, forges, type Forge } from "../shared/integrations";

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

export function forgeTokenEnvironment<T extends string | undefined>(replacement: T): Record<string, T> {
  const variables = [
    ...Object.values(forges).flatMap(({ tokenVariables }) => [...tokenVariables]),
    ...Object.values(atlassianServices).flatMap(({ tokenVariable, emailVariable }) => [tokenVariable, emailVariable]),
  ];
  return Object.fromEntries(variables.map(name => [name, replacement]));
}

export const withoutForgeTokens = forgeTokenEnvironment(undefined);

export async function forgeToken(forge: Forge, host: string, signal?: AbortSignal, allowEnvironment = true) {
  const { cli, tokenVariables } = forges[forge];
  const native = allowEnvironment && tokenVariables.slice(0, -1).find(key => process.env[key]);
  if (native) return { token: process.env[native]!, bearer: native === "OAUTH_TOKEN" };
  try {
    const args = forge === "github" ? ["auth", "token", "--hostname", host] : ["auth", "status", "--hostname", host, "--show-token"];
    const { stdout, stderr } = await execCommand(cli, args, {
      shell: false, timeout: 10_000, maxBuffer: 128 * 1024, signal,
      env: { ...process.env, ...withoutForgeTokens, NO_COLOR: "1", GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    const token = forge === "github" ? stdout.trim()
      : `${stdout}\n${stderr}`.match(/\bToken(?: found in [^:\r\n]+)?:\s+(\S+)\s*$/m)?.[1];
    if (token && /^[a-zA-Z0-9._-]+$/.test(token)) return { token, bearer: true };
  } catch {
    signal?.throwIfAborted();
  }
  const fallback = allowEnvironment ? process.env[tokenVariables.at(-1)!] : undefined;
  if (fallback) return { token: fallback, bearer: false };
}

export function configuredForgeHost(forge: Forge) {
  return forge === "github" ? "github.com" : process.env.GITLAB_HOST?.trim().toLowerCase() || "gitlab.com";
}

export async function forgeHasCredentials(forge: Forge, host = configuredForgeHost(forge), signal?: AbortSignal) {
  const configured = configuredForgeHost(forge);
  if (host !== configured && (forge === "github" || process.env.GITLAB_HOST)) return false;
  return Boolean(await forgeToken(forge, host, signal, host === configured));
}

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
import { execCommand } from "@getpaseo/plugin/server";
