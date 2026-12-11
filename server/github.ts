import { setTimeout as sleep } from "node:timers/promises";
import { forges } from "../shared/integrations";
import { forgeToken, jobPhase, readLogTail, remoteProject, type CheckWatch, type FailedCheck } from "./forge";
import { refreshManagedDescription } from "./change-description";

type Query = Record<string, string>;
type PullRequest = { number: number; html_url: string };
type ActionsRun = {
  id: number;
  workflow_id: number;
  event: string;
  run_attempt: number;
  head_sha: string;
  head_branch: string;
  head_repository: { full_name: string } | null;
  html_url: string;
  status: string;
  conclusion: string | null;
};
type ActionsJob = {
  id: number;
  name: string;
  html_url: string;
  check_run_url: string | null;
  status: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
};

const failure = new Set(["failure", "timed_out"]);

export class GitHub {
  readonly name = "GitHub";
  readonly requestName = "pull request";
  private readonly base: string;
  private readonly owner: string;
  private readonly repository: string;
  private credentials?: ReturnType<typeof forgeToken>;

  constructor(remote: string, private readonly signal: AbortSignal) {
    const { host, project } = remoteProject(remote);
    if (host !== "github.com") throw new Error("Choose a github.com Git remote for GitHub PR Repair.");
    if (!/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(project)) throw new Error("Use a GitHub remote with an owner and repository.");
    this.repository = project.toLowerCase();
    this.owner = project.split("/")[0];
    this.base = `https://api.github.com/repos/${project}`;
  }

  private async request(path: string, query: Query, body?: object, redirect: RequestRedirect = "error", method = body ? "POST" : "GET") {
    this.credentials ??= forgeToken("github", "github.com", this.signal);
    const auth = await this.credentials;
    if (!auth) throw new Error(`Sign in with gh or set ${forges.github.tokenVariables.join(" or ")} on the Paseo host.`);
    const url = new URL(this.base + path);
    url.search = new URLSearchParams(query).toString();
    return fetch(url, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
      redirect,
    });
  }

  private async json<T>(path: string, query: Query = {}, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const response = await this.request(path, query, body, "error", method);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub ${method} ${path || "(repository)"} returned HTTP ${response.status}.`);
    }
    return response.json() as Promise<T>;
  }

  private async list<T>(path: string, key: string, query: Query = {}) {
    const result: T[] = [];
    for (let page = 1; ; page++) {
      const data = await this.json<Record<string, T[]>>(path, { ...query, page: String(page), per_page: "100" });
      result.push(...data[key]);
      if (data[key].length < 100) return result;
    }
  }

  async defaultBranch() {
    return (await this.json<{ default_branch: string }>("")).default_branch;
  }

  async findRequest(branch: string, target: string, title?: string) {
    const find = async () => (await this.json<PullRequest[]>("/pulls", {
      state: "open", head: `${this.owner}:${branch}`, base: target,
    }))[0];
    let pr = await find();
    if (!pr && title) {
      try {
        pr = await this.json<PullRequest>("/pulls", {}, { title, head: branch, base: target });
      } catch (error) {
        this.signal.throwIfAborted();
        pr = await find();
        if (!pr) throw error;
      }
    }
    return pr && { number: pr.number, label: `#${pr.number}`, url: pr.html_url };
  }

  async updateDescription(number: number, sha: string, summary: string) {
    const path = `/pulls/${number}`;
    return refreshManagedDescription(sha, summary, this.signal, async () => {
      const pr = await this.json<{ body: string | null; head?: { sha: string }; state: string }>(path);
      return { body: pr.body, sha: pr.head?.sha ?? null, open: pr.state === "open" };
    }, body => this.json(path, {}, { body }, "PATCH"));
  }

  private async logTail(id: number) {
    try {
      const response = await this.request(`/actions/jobs/${id}/logs`, {}, undefined, "manual");
      if (response.ok) return await readLogTail(response);
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (response.status !== 302 || !location) return "";
      const url = new URL(location);
      if (url.protocol !== "https:" || url.username || url.password || url.port ||
        ![".actions.githubusercontent.com", ".blob.core.windows.net"].some(suffix => url.hostname.endsWith(suffix))) {
        return "";
      }
      const download = await fetch(url, {
        redirect: "error", signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
      });
      if (download.ok) return await readLogTail(download);
      await download.body?.cancel();
    } catch {
      this.signal.throwIfAborted();
    }
    return "";
  }

  private async diagnostics(job: ActionsJob) {
    const steps = job.steps?.filter(step => failure.has(step.conclusion ?? "")).map(step => step.name) ?? [];
    const lines = [`Conclusion: ${job.conclusion}`];
    if (steps.length) lines.push(`Failed steps: ${steps.join(", ")}`);
    const checkId = job.check_run_url?.match(/\/check-runs\/(\d+)$/)?.[1];
    if (checkId) {
      try {
        const annotations = await this.json<{ path: string; start_line: number; message: string }[]>(
          `/check-runs/${checkId}/annotations`, { per_page: "20" },
        );
        lines.push(...annotations.map(item => `${item.path}:${item.start_line} ${item.message}`));
      } catch {
        this.signal.throwIfAborted();
      }
    }
    const tail = await this.logTail(job.id);
    if (tail) lines.push(`Log tail:\n${tail}`);
    return lines.join("\n").slice(-8000);
  }

  async waitForChecks({ branch, sha, options, requiredJobs, signal, log, urls, updateJobs }: CheckWatch): Promise<FailedCheck[]> {
    const deadline = Date.now() + options.waitMinutes * 60_000;
    const completed = new Map<string, ActionsJob[]>();
    const selected = new Set(options.jobs);
    let previous = "";
    let missing = [...requiredJobs];
    let runKey = "";
    let stableSince = 0;
    log(`Waiting for GitHub Actions at ${sha.slice(0, 12)}.`);
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const runs = await this.list<ActionsRun>("/actions/runs", "workflow_runs", { branch, head_sha: sha });
      const latest = new Map<string, ActionsRun>();
      for (const run of runs) {
        if (run.head_sha !== sha || run.head_branch !== branch ||
          run.head_repository?.full_name.toLowerCase() !== this.repository) continue;
        const key = `${run.workflow_id}:${run.event}`;
        const known = latest.get(key);
        if (!known || run.id > known.id || (run.id === known.id && run.run_attempt > known.run_attempt)) latest.set(key, run);
      }
      const current = [...latest.values()].sort((a, b) => b.id - a.id);
      const key = current.map(run => `${run.id}:${run.run_attempt}`).join(",");
      if (key !== runKey) {
        runKey = key;
        stableSince = Date.now();
      }
      const jobs: ActionsJob[] = [];
      let allRunsHaveJobs = true;
      for (const run of current) {
        const attempt = `${run.id}:${run.run_attempt}`;
        const runJobs = completed.get(attempt) ?? await this.list<ActionsJob>(
          `/actions/runs/${run.id}/jobs`, "jobs", { filter: "latest" },
        );
        if (run.status === "completed" && runJobs.length && runJobs.every(job => job.status === "completed")) {
          completed.set(attempt, runJobs);
        }
        allRunsHaveJobs &&= runJobs.length > 0 || run.status === "completed";
        jobs.push(...runJobs);
      }
      if (current.length) {
        urls("pipelineUrl", current[0].html_url);
        missing = [...requiredJobs].filter(name => !jobs.some(job => job.name === name));
        const relevant = jobs.filter(job => !selected.size || selected.has(job.name));
        updateJobs?.(relevant.map(job => ({
          id: String(job.id), name: job.name, phase: jobPhase(job.conclusion ?? job.status, job.status === "completed"),
        })));
        const summary = "Actions jobs: " + (relevant.map(job => `${job.name}=${job.conclusion ?? job.status}`).join(", ") || "waiting for matching jobs");
        if (summary !== previous) log(summary);
        previous = summary;
        const allRunsComplete = current.every(run => run.status === "completed");
        const settled = Date.now() - stableSince >= 10_000;
        if (settled && allRunsHaveJobs && !missing.length && relevant.length &&
          relevant.every(job => job.status === "completed") && (selected.size || allRunsComplete)) {
          const failed = relevant.filter(job => failure.has(job.conclusion ?? ""));
          if (failed.length) {
            if (!selected.size) for (const job of relevant) requiredJobs.add(job.name);
            urls("pipelineUrl", failed[0].html_url);
            return failed.map(job => ({ name: job.name, url: job.html_url, diagnostics: () => this.diagnostics(job) }));
          }
          const blocked = relevant.filter(job => job.conclusion !== "success");
          if (blocked.length) {
            throw new Error(`Jobs need attention: ${blocked.map(job => `${job.name} (${job.conclusion ?? job.status})`).join(", ")}.`);
          }
          if (!selected.size && current.some(run => run.conclusion !== "success")) {
            throw new Error("A GitHub Actions workflow ended without success. Open the run to see its status.");
          }
          log("All requested jobs succeeded.");
          return [];
        }
        if (settled && allRunsComplete && !selected.size && !jobs.length) {
          throw new Error("The GitHub Actions runs have no jobs. Open the run to see its status.");
        }
      }
      await sleep(5000, undefined, { signal });
    }
    const detail = missing.length ? ` Jobs not found: ${missing.join(", ")}.` : "";
    throw new Error(`GitHub Actions did not finish for ${sha.slice(0, 12)} within ${options.waitMinutes} minutes.${detail}`);
  }
}
