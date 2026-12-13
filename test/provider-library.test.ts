import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { readProviderLibrary } from "../server/provider-library";

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "paseo-provider-library-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cwd = join(home, "repo", "packages", "app");
  await mkdir(cwd, { recursive: true });
  const write = async (path: string, text: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  const options = { home, claudeHome: join(home, ".claude"), codexHome: join(home, ".codex") };
  return { home, cwd, write, options };
}

test("native provider definitions parse metadata and expose only relevant hook/agent settings", async t => {
  const { home, cwd, write, options } = await fixture(t);
  const secret = "private-provider-token-never-return";
  const marker = join(home, "hook-was-run");
  await write(join(home, ".claude", "skills", "review", "SKILL.md"), '---\nname: Careful review\ndescription: |\n  Review code thoroughly.\n---\nInspect changed behavior.');
  await write(join(home, ".claude", "agents", "reviewer.md"), '---\nname: native-reviewer\ndescription: Read-only review\n---\nReturn findings.');
  await write(join(home, ".claude", "settings.json"), JSON.stringify({ env: { API_TOKEN: secret }, permissions: { secret },
    hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: `touch ${marker}`, timeout: 7, authorization: secret }] }] } }));
  await write(join(home, ".codex", "skills", "verify", "SKILL.md"), '---\ndescription: Verify result\n---\nRun relevant checks.');
  await write(join(home, ".agents", "skills", "shared", "SKILL.md"), '---\nname: Shared skill\n---\nInspect the task.');
  await write(join(home, ".codex", "config.toml"), `api_key = "${secret}"\nnotify = ["echo", "done"]\n[agents.reviewer]\ndescription = "Codex reviewer"\nconfig_file = "agents/reviewer.toml"\n`);
  await write(join(home, ".codex", "agents", "reviewer.toml"), `developer_instructions = "Review correctness."\napi_key = "${secret}"`);
  const result = await readProviderLibrary(cwd, options);
  assert.deepEqual(result.warnings, []);
  assert.ok(result.entries.some(entry => entry.provider === "claude" && entry.kind === "skills" && entry.name === "Careful review" && entry.details === "Inspect changed behavior."));
  assert.ok(result.entries.some(entry => entry.provider === "claude" && entry.kind === "agents" && entry.details === "Return findings."));
  assert.ok(result.entries.some(entry => entry.provider === "codex" && entry.kind === "skills" && entry.name === "verify"));
  assert.ok(result.entries.some(entry => entry.provider === "codex" && entry.kind === "skills" && entry.name === "Shared skill"));
  const codexAgent = result.entries.find(entry => entry.provider === "codex" && entry.kind === "agents");
  assert.equal(codexAgent?.details, "Review correctness.");
  const hook = result.entries.find(entry => entry.provider === "claude" && entry.kind === "hooks");
  assert.ok(hook);
  assert.equal(JSON.parse(hook.details).command, `touch ${marker}`);
  assert.equal(JSON.parse(hook.details).timeout, 7);
  assert.ok(result.entries.some(entry => entry.provider === "codex" && entry.kind === "hooks" && entry.name === "notify"));
  assert.ok(!JSON.stringify(result).includes(secret), "Non-hook settings and unrelated referenced-agent secrets must stay private.");
  await assert.rejects(access(marker), { code: "ENOENT" }, "Discovery must never execute hooks.");
});

test("project ancestors inherit definitions, distinct sources remain visible, and reload rereads content", async t => {
  const { home, cwd, write, options } = await fixture(t);
  const ancestor = join(home, "repo", ".claude", "skills", "same", "SKILL.md");
  const local = join(cwd, ".claude", "skills", "same", "SKILL.md");
  await write(ancestor, '---\nname: Repeated\n---\nInherited instructions.');
  await write(local, '---\nname: Repeated\n---\nLocal instructions.');
  await write(join(home, "repo", ".codex", "config.toml"), '[agents.worker]\ndescription = "Inherited Codex agent"');
  const first = await readProviderLibrary(cwd, options);
  const repeated = first.entries.filter(entry => entry.name === "Repeated");
  assert.equal(repeated.length, 2, "Same names from different source paths are independently inspectable.");
  assert.ok(repeated.every(entry => entry.scope === "project"));
  assert.ok(first.entries.some(entry => entry.name === "worker" && entry.scope === "project"));
  await write(local, '---\nname: Repeated\n---\nChanged on disk.');
  const second = await readProviderLibrary(cwd, options);
  assert.equal(second.entries.find(entry => entry.source === local)?.details, "Changed on disk.");
  const deduplicated = await readProviderLibrary(cwd, { ...options, claudeHome: join(cwd, ".claude") });
  assert.equal(deduplicated.entries.filter(entry => entry.source === local).length, 1, "A configured user home also found as project source must not duplicate entries.");
});

test("malformed or oversized definitions warn while valid sibling files and native notify remain available", async t => {
  const { home, cwd, write, options } = await fixture(t);
  await write(join(home, ".claude", "skills", "broken", "SKILL.md"), '---\nname: [broken\n---\nBad YAML');
  await write(join(home, ".claude", "skills", "valid", "SKILL.md"), '---\nname: Valid\n---\nGood body.');
  await write(join(home, ".claude", "settings.local.json"), '{bad json');
  await write(join(home, ".claude", "agents", "oversized.md"), "x".repeat(131073));
  await write(join(home, ".codex", "config.toml"), 'notify = ["echo", "done"]\n[agents.broken]\nconfig_file = "agents/broken.toml"\n[agents.valid]\nconfig_file = "agents/valid.toml"');
  await write(join(home, ".codex", "agents", "broken.toml"), 'developer_instructions = "unterminated');
  await write(join(home, ".codex", "agents", "valid.toml"), 'developer_instructions = "Good Codex instructions."');
  const result = await readProviderLibrary(cwd, options);
  assert.ok(result.entries.some(entry => entry.name === "Valid"));
  assert.ok(result.entries.some(entry => entry.provider === "codex" && entry.name === "valid" && entry.details === "Good Codex instructions."));
  assert.ok(result.entries.some(entry => entry.provider === "codex" && entry.name === "notify"));
  assert.ok(result.warnings.some(message => message.includes("broken") && message.includes("Could not parse")));
  assert.ok(result.warnings.some(message => message.includes("settings.local.json")));
  assert.ok(result.warnings.some(message => message.includes("oversized.md")));
  assert.ok(!result.entries.some(entry => entry.name === "oversized"));
});

test("provider discovery rejects relative, missing, and non-directory project paths", async t => {
  const { home, write, options } = await fixture(t);
  await assert.rejects(readProviderLibrary("relative/project", options), /absolute/);
  await assert.rejects(readProviderLibrary(join(home, "missing"), options));
  const file = join(home, "plain-file");
  await write(file, "not a directory");
  await assert.rejects(readProviderLibrary(file, options), /directory/);
});

test("installed Claude plugins respect project boundaries and expose native hooks; Codex system skills are included", async t => {
  const { home, cwd, write, options } = await fixture(t);
  const userPlugin = join(home, "installed", "user");
  const projectPlugin = join(home, "installed", "project");
  const siblingPlugin = join(home, "installed", "sibling");
  const registry = join(home, ".claude", "plugins", "installed_plugins.json");
  await write(registry, JSON.stringify({ version: 2, plugins: {
    "user@test": [{ scope: "user", installPath: userPlugin }],
    "project@test": [{ scope: "project", installPath: projectPlugin, projectPath: join(home, "repo") }],
    "sibling@test": [{ scope: "project", installPath: siblingPlugin, projectPath: join(home, "repo-other") }],
  } }));
  await write(join(userPlugin, "skills", "plugin-skill", "SKILL.md"), '---\nname: User plugin skill\n---\nUse plugin instructions.');
  await write(join(projectPlugin, "agents", "worker.md"), '---\nname: Project plugin worker\n---\nInspect project.');
  await write(join(projectPlugin, "hooks", "hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }] } }));
  await write(join(siblingPlugin, "agents", "not-in-scope.md"), '---\nname: Sibling plugin worker\n---\nNot inherited.');
  await write(join(home, ".codex", "skills", ".system", "system-test", "SKILL.md"), '---\nname: Native system skill\n---\nSystem instructions.');
  const result = await readProviderLibrary(cwd, options);
  assert.ok(result.entries.some(entry => entry.name === "User plugin skill" && entry.scope === "user"));
  assert.ok(result.entries.some(entry => entry.name === "Project plugin worker" && entry.scope === "project"));
  assert.ok(result.entries.some(entry => entry.kind === "hooks" && entry.source === join(projectPlugin, "hooks", "hooks.json")));
  assert.ok(result.entries.some(entry => entry.name === "Native system skill"));
  assert.ok(!result.entries.some(entry => entry.name === "Sibling plugin worker"));
  const userOnly = await readProviderLibrary(undefined, options);
  assert.ok(userOnly.entries.some(entry => entry.name === "User plugin skill"));
  assert.ok(!userOnly.entries.some(entry => entry.name === "Project plugin worker"));
  await write(registry, '{invalid registry');
  const invalid = await readProviderLibrary(cwd, options);
  assert.ok(invalid.warnings.some(message => message.includes("installed_plugins.json")));
  assert.ok(invalid.entries.some(entry => entry.name === "Native system skill"), "Invalid plugin registry does not suppress other provider results.");
});
