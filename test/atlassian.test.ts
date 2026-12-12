import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { atlassianHasCredentials, atlassianTools, readAtlassian } from "../server/atlassian";
import { forgeTokenEnvironment } from "../server/forge";
import { defaultIntegrations, integrationHost, integrationSettings, type Integrations } from "../shared/integrations";

const signal = new AbortController().signal;

test("Atlassian integrations default off and reject invalid hosts", async () => {
  assert.deepEqual(integrationSettings.schema.parse({ github: true, gitlab: false }), { github: true, gitlab: false });
  for (const host of ["http://jira.example.com", "https://user:secret@jira.example.com", "https://jira.example.com?token=secret", "https://jira.example.com/#fragment", "not a url"]) {
    assert.equal(integrationHost.safeParse(host).success, false, host);
  }
  assert.equal(integrationHost.safeParse("https://docs.example.com/confluence").success, true);
  assert.equal(integrationSettings.schema.safeParse({ jira: { enabled: true, host: "" } }).success, false);
  await assert.rejects(readAtlassian("jira", defaultIntegrations, { operation: "read", id: "PROJ-1" }, signal), /integration is off/);
});

test("Atlassian reads use configured hosts, bounded searches, daemon credentials, and safe failures", async t => {
  const previousEnvironment = process.env;
  process.env = { ...process.env, JIRA_API_TOKEN: "jira-secret", JIRA_EMAIL: "user@example.com",
    CONFLUENCE_API_TOKEN: "confluence-secret", CONFLUENCE_EMAIL: "" };
  t.after(() => { process.env = previousEnvironment; });
  const calls: { url: URL; options: RequestInit }[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    calls.push({ url, options });
    return Response.json({ results: [{ id: "123" }] });
  });
  const settings: Integrations = { ...defaultIntegrations,
    jira: { enabled: true, host: "https://company.atlassian.net/" },
    confluence: { enabled: true, host: "https://docs.example.com/confluence/" } };
  assert.equal(atlassianHasCredentials("jira"), true);
  await readAtlassian("jira", settings, { operation: "search", query: "project = PROJ" }, signal);
  assert.equal(calls[0].url.pathname, "/rest/api/3/search/jql");
  assert.equal(calls[0].url.searchParams.get("jql"), "project = PROJ");
  assert.equal(calls[0].url.searchParams.get("maxResults"), "20");
  assert.equal(new Headers(calls[0].options.headers).get("Authorization"), `Basic ${Buffer.from("user@example.com:jira-secret").toString("base64")}`);
  assert.equal(calls[0].options.redirect, "error");
  assert.ok(calls[0].options.signal);
  await readAtlassian("confluence", settings, { operation: "read", id: "123" }, signal);
  assert.equal(calls[1].url.pathname, "/confluence/rest/api/content/123");
  assert.equal(calls[1].url.searchParams.get("expand"), "body.storage,version,space");
  assert.equal(new Headers(calls[1].options.headers).get("Authorization"), "Bearer confluence-secret");
  await readAtlassian("confluence", settings, { operation: "search", query: "type = page" }, signal);
  assert.equal(calls[2].url.pathname, "/confluence/rest/api/content/search");
  assert.equal(calls[2].url.searchParams.get("cql"), "type = page");
  assert.equal(calls[2].url.searchParams.get("limit"), "20");
  settings.jira!.host = "https://jira.example.com/jira";
  delete process.env.JIRA_EMAIL;
  await readAtlassian("jira", settings, { operation: "read", id: "PROJ-1" }, signal);
  assert.equal(calls[3].url.pathname, "/jira/rest/api/2/issue/PROJ-1");
  assert.equal(new Headers(calls[3].options.headers).get("Authorization"), "Bearer jira-secret");
  const tools = atlassianTools(async () => settings);
  for (const tool of tools) {
    assert.equal(z.toJSONSchema(tool.input).type, "object", "Provider tools require object input schemas.");
    assert.equal(tool.input.safeParse({ operation: "search" }).success, false);
    assert.equal(tool.input.safeParse({ operation: "read" }).success, false);
  }
  assert.equal(tools[0].input.safeParse({ operation: "read", id: "../other" }).success, false);
  settings.jira!.enabled = false;
  const context = { signal } as Parameters<typeof tools[0]["execute"]>[1];
  const result = await tools[0].execute({ operation: "read", id: "PROJ-1" }, context);
  assert.equal(result.isError, true);
  assert.equal(calls.length, 4);
  settings.jira!.enabled = true;
  fetchMock.mock.mockImplementation(async () => new Response("secret diagnostics", { status: 401 }));
  await assert.rejects(readAtlassian("jira", settings, { operation: "read", id: "PROJ-1" }, signal), /HTTP 401/);
  fetchMock.mock.mockImplementation(async () => { throw new Error("jira-secret"); });
  await assert.rejects(readAtlassian("jira", settings, { operation: "read", id: "PROJ-1" }, signal), error =>
    error instanceof Error && !error.message.includes("jira-secret"));
  fetchMock.mock.mockImplementation(async () => new Response("x".repeat(1024 * 1024 + 1)));
  await assert.rejects(readAtlassian("jira", settings, { operation: "read", id: "PROJ-1" }, signal), /exceeds 1 MiB/);
  delete process.env.JIRA_API_TOKEN;
  assert.equal(atlassianHasCredentials("jira"), false);
  await assert.rejects(readAtlassian("jira", settings, { operation: "read", id: "PROJ-1" }, signal), /Set JIRA_API_TOKEN/);
  for (const name of ["JIRA_API_TOKEN", "JIRA_EMAIL", "CONFLUENCE_API_TOKEN", "CONFLUENCE_EMAIL"]) {
    assert.equal(forgeTokenEnvironment("")[name], "");
    assert.ok(Object.hasOwn(forgeTokenEnvironment(undefined), name));
    assert.equal(forgeTokenEnvironment(undefined)[name], undefined);
  }
});
