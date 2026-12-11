import { setTimeout as sleep } from "node:timers/promises";
import { forges } from "../shared/integrations";
import { forgeToken, jobPhase, readLogTail, remoteProject, type CheckWatch, type FailedCheck } from "./forge";
import { refreshManagedDescription } from "./change-description";

type Query = Record<string, string>;
export type Pipeline = { id: number; sha: string; status: string; web_url: string };
export type Job = { id: number; name: string; status: string; web_url: string };
export type MergeRequest = { iid: number; web_url: string };

export class GitLab {
  readonly name = "GitLab";
  readonly requestName = "merge request";
  private readonly base: string;
  private readonly host: string;
  private readonly allowEnvironment: boolean;
  private credentials?: ReturnType<typeof forgeToken>;

  constructor(remote: string, private readonly signal: AbortSignal) {
    const { host, project } = remoteProject(remote);
    const configuredHost = process.env.GITLAB_HOST?.trim().toLowerCase();
    if (configuredHost && host !== configuredHost) {
      throw new Error("The remote host must match GITLAB_HOST before sending the API token.");
    }
    this.host = host;
    this.allowEnvironment = host === (configuredHost ?? "gitlab.com");
    this.base = `https://${host}/api/v4/projects/${encodeURIComponent(project)}`;
  }

  private async request(path: string, query: Query = {}, body?: object, method = body ? "POST" : "GET") {
    this.credentials ??= forgeToken("gitlab", this.host, this.signal, this.allowEnvironment);
    const auth = await this.credentials;
    if (!auth) throw new Error(`Sign in with glab for ${this.host} or set GITLAB_HOST and ${forges.gitlab.tokenVariables.join(" or ")} on the Paseo host.`);
    const url = new URL(this.base + path);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: { "Content-Type": "application/json", ...(auth.bearer
        ? { Authorization: `Bearer ${auth.token}` } : { "PRIVATE-TOKEN": auth.token }) },
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitLab ${method} ${path || "(project)"} returned HTTP ${response.status}.`);
    }
    return response;
  }

  async json<T>(path: string, query?: Query, body?: object, method?: string): Promise<T> {
    return (await this.request(path, query, body, method)).json() as Promise<T>;
  }

  async list<T>(path: string, query: Query = {}): Promise<T[]> {
    const result: T[] = [];
    for (let page = 1; ; page++) {
      const response = await this.request(path, { ...query, page: String(page), per_page: "100" });
      const items = await response.json() as T[];
      result.push(...items);
      if (items.length < 100) return result;
    }
  }

  async defaultBranch() {
    return (await this.json<{ default_branch: string }>("")).default_branch;
  }

  async findRequest(branch: string, target: string, title?: string) {
    const find = async () => (await this.list<MergeRequest & { source_project_id: number; target_project_id: number }>(
      "/merge_requests", { state: "opened", source_branch: branch, target_branch: target },
    )).find(item => item.source_project_id === item.target_project_id);
    let mr: MergeRequest | undefined = await find();
    if (!mr && title) {
      try {
        mr = await this.json<MergeRequest>("/merge_requests", {}, {
          source_branch: branch, target_branch: target, title,
        });
      } catch (error) {
        this.signal.throwIfAborted();
        mr = await find();
        if (!mr) throw error;
      }
    }
    return mr && { number: mr.iid, label: `!${mr.iid}`, url: mr.web_url };
  }

  async updateDescription(number: number, sha: string, summary: string) {
    const path = `/merge_requests/${number}`;
    return refreshManagedDescription(sha, summary, this.signal, async () => {
      const mr = await this.json<{ description: string | null; sha: string | null; state: string }>(path);
      return { body: mr.description, sha: mr.sha, open: mr.state === "opened" };
    }, description => this.json(path, {}, { description }, "PUT"));
  }

  private async trace(id: number) {
    try {
      const response = await this.request(`/jobs/${id}/trace`);
      return await readLogTail(response);
    } catch {
      this.signal.throwIfAborted();
      return "(Trace unavailable. Use the job URL.)";
    }
  }

  async waitForChecks({ branch, sha, request, options: o, requiredJobs, ...h }: CheckWatch): Promise<FailedCheck[]> {
    const started = Date.now();
    const deadline = started + o.waitMinutes * 60_000;
    h.log(`Waiting for GitLab CI at ${sha.slice(0, 12)}.`);
    let previous = "";
    while (Date.now() < deadline) {
      h.signal.throwIfAborted();
      const mrPipelines = request ? await this.list<Pipeline>(`/merge_requests/${request.number}/pipelines`) : [];
      let pipeline = mrPipelines.filter(item => item.sha === sha).sort((a, b) => b.id - a.id)[0];
      if (!pipeline && (!request || Date.now() - started >= 30_000)) {
        pipeline = (await this.list<Pipeline>("/pipelines", { sha, ref: branch }))
          .sort((a, b) => b.id - a.id)[0];
      }
      if (pipeline) {
        h.urls("pipelineUrl", pipeline.web_url);
        const pipelineJobs = await this.list<Job>(`/pipelines/${pipeline.id}/jobs`);
        const jobs = assessJobs(pipelineJobs, o.jobs);
        h.updateJobs?.(jobs.relevant.map(job => ({
          id: String(job.id), name: job.name, phase: jobPhase(job.status),
        })));
        const missing = [...requiredJobs].filter(name => !pipelineJobs.some(job => job.name === name));
        const summary = `Pipeline #${pipeline.id} (${pipeline.status}): `
          + (jobs.relevant.map(job => `${job.name}=${job.status}`).join(", ") || "no matching jobs");
        if (summary !== previous) h.log(summary);
        previous = summary;
        if (jobs.successful && !missing.length && (o.jobs.length > 0 || pipeline.status === "success")) {
          h.log("All requested jobs succeeded.");
          return [];
        }
        if (["success", "failed", "canceled", "skipped", "manual"].includes(pipeline.status)) {
          if (missing.length) throw new Error(`Jobs absent from this pipeline: ${missing.join(", ")}.`);
          if (!o.jobs.length) for (const job of jobs.relevant) requiredJobs.add(job.name);
          if (jobs.failed.length) return jobs.failed.map(job => ({
            name: job.name, url: job.web_url, diagnostics: () => this.trace(job.id),
          }));
          if (!jobs.relevant.length) throw new Error("The pipeline has no jobs.");
          if (jobs.blocked.length) {
            throw new Error(`Jobs need attention: ${jobs.blocked.map(job => `${job.name} (${job.status})`).join(", ")}.`);
          }
          if (jobs.successful) throw new Error(`Pipeline #${pipeline.id} ended with status ${pipeline.status}.`);
        }
      }
      await sleep(5000, undefined, { signal: h.signal });
    }
    throw new Error(`CI did not finish for ${sha.slice(0, 12)} within ${o.waitMinutes} minutes.`);
  }
}

export function assessJobs(jobs: Job[], selected: string[]) {
  const latest = new Map<string, Job>();
  for (const job of jobs) {
    if ((latest.get(job.name)?.id ?? 0) < job.id) latest.set(job.name, job);
  }
  const missing = selected.filter(name => !latest.has(name));
  const relevant = [...latest.values()].filter(job => !selected.length || selected.includes(job.name));
  return {
    missing,
    relevant,
    failed: relevant.filter(job => job.status === "failed"),
    successful: relevant.length > 0 && !missing.length && relevant.every(job => job.status === "success"),
    blocked: relevant.filter(job => ["manual", "skipped", "canceled"].includes(job.status)),
  };
}
