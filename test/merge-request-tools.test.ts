import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { mergeRequestTools, readMergeRequest } from "../server/merge-request-tools";
import { defaultIntegrations, forges } from "../shared/integrations";

const signal = new AbortController().signal;
function environment(t: TestContext) {
  const previous = process.env;
  process.env = { ...previous, GH_TOKEN: "github-secret", GITLAB_TOKEN: "gitlab-secret", GITLAB_HOST: "git.example.com:8443" };
  t.after(() => { process.env = previous; });
}

test("merge request tools require object inputs, scoped project paths, and enabled settings", async t => {
  environment(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const tools = mergeRequestTools(async () => defaultIntegrations);
  assert.deepEqual(tools.map(tool => tool.name), ["paseo_workflows_github", "paseo_workflows_gitlab"]);
  for (const tool of tools) {
    assert.equal(z.toJSONSchema(tool.input).type, "object");
    assert.equal(tool.input.safeParse({ operation: "read", project: "owner/repo" }).success, false);
    for (const project of ["https://evil.example/owner/repo", "owner/../repo", "owner/./repo", "owner/repo?private=1", "owner/%2e%2e/repo", "owner\\repo", "owner", "/owner/repo"]) {
      assert.equal(tool.input.safeParse({ operation: "search", project }).success, false, project);
    }
    for (const id of [0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(tool.input.safeParse({ operation: "read", project: "owner/repo", id }).success, false);
    }
  }
  await assert.rejects(readMergeRequest("gitlab", { ...defaultIntegrations, gitlab: false }, { operation: "search", project: "group/repo" }, signal), /integration is off/);
  await assert.rejects(readMergeRequest("github", defaultIntegrations, { operation: "search", project: "group/subgroup/repo" }, signal), /owner\/repository/);
  process.env.GITLAB_HOST = "git.example.com/other-host";
  await assert.rejects(readMergeRequest("gitlab", defaultIntegrations, { operation: "search", project: "group/repo" }, signal), /valid GitLab hostname/);
  process.env.GITLAB_HOST = "user:password@git.example.com";
  await assert.rejects(readMergeRequest("gitlab", defaultIntegrations, { operation: "search", project: "group/repo" }, signal), /valid GitLab hostname/);
  assert.equal(fetch.mock.calls.length, 0);
});

test("merge request tools use safe endpoints, daemon credentials, newest-open ordering, and bounded results", async t => {
  environment(t);
  const requests: { url: URL; options: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    requests.push({ url, options });
    return Response.json(url.pathname.endsWith("/pulls")
      ? [{ number: 2, title: "Fix Jira", body: "Requested behavior", html_url: "https://github.com/owner/repo/pull/2" },
        { number: 1, title: "Older change", body: "Unrelated" }]
      : { iid: 7, title: "Latest MR", description: "Implement this", web_url: "https://git.example.com/group/repo/-/merge_requests/7" });
  });
  const read = await readMergeRequest("gitlab", defaultIntegrations, { operation: "read", project: "group/subgroup/repo", id: 7 }, signal);
  assert.deepEqual(read, { iid: 7, title: "Latest MR", description: "Implement this", web_url: "https://git.example.com/group/repo/-/merge_requests/7" });
  assert.equal(requests[0].url.href, "https://git.example.com:8443/api/v4/projects/group%2Fsubgroup%2Frepo/merge_requests/7");
  assert.equal(new Headers(requests[0].options.headers).get("PRIVATE-TOKEN"), "gitlab-secret");
  await readMergeRequest("gitlab", defaultIntegrations, { operation: "search", project: "group/repo", query: "fix crash" }, signal);
  assert.equal(requests[1].url.searchParams.get("state"), "opened");
  assert.equal(requests[1].url.searchParams.get("order_by"), "created_at");
  assert.equal(requests[1].url.searchParams.get("sort"), "desc");
  assert.equal(requests[1].url.searchParams.get("per_page"), "20");
  assert.equal(requests[1].url.searchParams.get("search"), "fix crash");
  delete process.env.GITLAB_HOST;
  delete process.env.GITLAB_TOKEN;
  process.env.OAUTH_TOKEN = "oauth-secret";
  await readMergeRequest("gitlab", defaultIntegrations, { operation: "search", project: "group/repo" }, signal);
  assert.equal(requests[2].url.origin, "https://gitlab.com");
  assert.equal(new Headers(requests[2].options.headers).get("Authorization"), "Bearer oauth-secret");
  assert.equal(new Headers(requests[2].options.headers).get("PRIVATE-TOKEN"), null);
  const search = await readMergeRequest("github", defaultIntegrations, { operation: "search", project: "owner/repo", query: "JIRA" }, signal);
  assert.equal(requests[3].url.pathname, "/repos/owner/repo/pulls");
  assert.equal(requests[3].url.origin, "https://api.github.com");
  assert.equal(requests[3].url.searchParams.get("state"), "open");
  assert.equal(requests[3].url.searchParams.get("sort"), "created");
  assert.equal(requests[3].url.searchParams.get("direction"), "desc");
  assert.equal(requests[3].url.searchParams.get("per_page"), "20");
  assert.equal((search as unknown[]).length, 1);
  assert.equal(new Headers(requests[3].options.headers).get("Authorization"), "Bearer github-secret");
  await readMergeRequest("github", defaultIntegrations, { operation: "read", project: "owner/repo", id: 2 }, signal);
  assert.equal(requests[4].url.href, "https://api.github.com/repos/owner/repo/pulls/2");
  for (const { options } of requests) {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
  }
});

test("merge request tools reject missing credentials and scrub errors while enforcing cancellation and size limits", async t => {
  environment(t);
  const request = { operation: "read" as const, project: "owner/repo", id: 1 };
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("github-secret diagnostic body", { status: 403 }));
  await assert.rejects(readMergeRequest("github", defaultIntegrations, request, signal), error =>
    error instanceof Error && /HTTP 403/.test(error.message) && !error.message.includes("secret"));
  fetch.mock.mockImplementation(async () => { throw new Error("GitHub github-secret"); });
  await assert.rejects(readMergeRequest("github", defaultIntegrations, request, signal), error =>
    error instanceof Error && /could not be completed/.test(error.message) && !error.message.includes("secret"));
  fetch.mock.mockImplementation(async () => new Response("x".repeat(1024 * 1024 + 1)));
  await assert.rejects(readMergeRequest("github", defaultIntegrations, request, signal), /exceeds 1 MiB/);
  fetch.mock.mockImplementation(async () => new Response("invalid JSON with github-secret"));
  await assert.rejects(readMergeRequest("github", defaultIntegrations, request, signal), error =>
    error instanceof Error && !error.message.includes("secret"));
  const aborted = new AbortController();
  aborted.abort();
  const calls = fetch.mock.calls.length;
  await assert.rejects(readMergeRequest("github", defaultIntegrations, request, aborted.signal), { name: "AbortError" });
  assert.equal(fetch.mock.calls.length, calls);
  const settings = { ...defaultIntegrations };
  const tools = mergeRequestTools(async () => settings);
  settings.github = false;
  const result = await tools[0].execute(request, { signal } as Parameters<typeof tools[0]["execute"]>[1]);
  assert.equal(result.isError, true);
  assert.equal(fetch.mock.calls.length, calls);
  for (const { tokenVariables } of Object.values(forges)) for (const key of tokenVariables) delete process.env[key];
  process.env.PATH = "";
  await assert.rejects(readMergeRequest("github", defaultIntegrations, request, signal), /credentials are missing/);
  await assert.rejects(readMergeRequest("gitlab", defaultIntegrations, request, signal), /credentials are missing/);
  assert.equal(fetch.mock.calls.length, calls);
});
