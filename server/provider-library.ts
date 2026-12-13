import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse as yaml } from "yaml";
import { parse as toml } from "smol-toml";
import type { ProviderEntry } from "../shared/provider-library";

type Options = { home?: string; claudeHome?: string; codexHome?: string };
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown) => typeof value === "string" ? value : "";

// Read definitions only. Discovery never starts a provider, executes a hook, or returns other settings.
export async function readProviderLibrary(cwd?: string, options: Options = {}) {
  if (cwd && !isAbsolute(cwd)) throw new Error("Enter an absolute project directory on the Paseo host.");
  const home = options.home ?? homedir();
  const claude = options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  const codex = options.codexHome ?? process.env.CODEX_HOME ?? join(home, ".codex");
  const entries: ProviderEntry[] = [];
  const warnings = new Set<string>();
  const seen = new Set<string>();
  const read = async (file: string) => {
    try {
      if ((await stat(file)).size > 131072) throw new Error("oversized");
      return await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.add(`Could not read ${file} (unreadable or larger than 128 KB).`);
    }
  };
  const list = async (directory: string) => {
    try { return (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.add(`Could not list ${directory}.`); return []; }
  };
  const add = (entry: Omit<ProviderEntry, "id">) => {
    const id = `${entry.provider}:${entry.kind}:${entry.source}:${entry.name}`;
    if (seen.has(id)) return;
    seen.add(id);
    if (entries.length >= 500) { warnings.add("Showing the first 500 provider definitions. Narrow the project directory to see fewer entries."); return; }
    entries.push({ ...entry, id, details: entry.details.slice(0, 16000), description: entry.description.slice(0, 1000) });
  };
  const markdown = async (source: string, provider: ProviderEntry["provider"], kind: "skills" | "agents", scope: ProviderEntry["scope"]) => {
    const text = await read(source);
    if (text === undefined) return;
    try {
      const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
      const metadata = match ? record(yaml(match[1], { maxAliasCount: 50 })) : {};
      const body = match ? text.slice(match[0].length) : text;
      add({ provider, kind, scope, source, name: string(metadata.name) || (kind === "skills" ? basename(dirname(source)) : basename(source, ".md")),
        description: string(metadata.description), details: body.trim() });
    } catch { warnings.add(`Could not parse ${source}.`); }
  };
  const skills = async (directory: string, provider: ProviderEntry["provider"], scope: ProviderEntry["scope"], depth = 0) => {
    for (const item of await list(directory)) {
      if (item.isDirectory() || item.isSymbolicLink()) {
        if (item.name === ".system" && depth < 2) await skills(join(directory, item.name), provider, scope, depth + 1);
        else await markdown(join(directory, item.name, "SKILL.md"), provider, "skills", scope);
      }
    }
  };
  const claudeDefinitions = async (directory: string, scope: ProviderEntry["scope"]) => {
    await skills(join(directory, "skills"), "claude", scope);
    for (const item of await list(join(directory, "agents"))) {
      if (item.name.endsWith(".md")) await markdown(join(directory, "agents", item.name), "claude", "agents", scope);
    }
    for (const file of ["settings.json", "settings.local.json", "hooks/hooks.json"]) {
      const source = join(directory, file); const text = await read(source);
      if (text === undefined) continue;
      try {
        const hooks = record(record(JSON.parse(text)).hooks);
        for (const [event, groups] of Object.entries(hooks)) {
          if (!Array.isArray(groups)) continue;
          for (const [groupIndex, group] of groups.entries()) {
            const { matcher, hooks } = record(group);
            if (!Array.isArray(hooks)) continue;
            for (const [index, hook] of hooks.entries()) {
              const item = record(hook);
              add({ provider: "claude", kind: "hooks", scope, source,
                name: `${event}${string(matcher) ? ` · ${matcher}` : ""} (${groupIndex + 1}.${index + 1})`,
                description: `Provider lifecycle hook · ${string(item.type) || "unknown type"}`,
                details: JSON.stringify({ event, matcher, type: item.type, command: item.command, prompt: item.prompt, url: item.url, timeout: item.timeout }, null, 2) });
            }
          }
        }
      } catch { warnings.add(`Could not parse ${source}.`); }
    }
  };
  const codexDefinitions = async (directory: string, scope: ProviderEntry["scope"]) => {
    await skills(join(directory, "skills"), "codex", scope);
    const source = join(directory, "config.toml"); const text = await read(source);
    if (text === undefined) return;
    try {
      const config = toml(text);
      for (const [name, value] of Object.entries(record(config.agents))) {
        const agent = record(value);
        if (!Object.keys(agent).length) continue;
        const file = string(agent.config_file);
        const agentFile = file ? resolve(directory, file) : source;
        let details = string(agent.description);
        if (file) {
          const body = await read(agentFile);
          if (body === undefined) continue;
          try { details = string(toml(body).developer_instructions) || "No developer instructions in this agent configuration."; }
          catch { warnings.add(`Could not parse ${agentFile}.`); continue; }
        }
        add({ provider: "codex", kind: "agents", scope, name, source: agentFile, description: string(agent.description), details });
      }
      // Codex notify is a native notification command, not a workflow before/after hook.
      if (Array.isArray(config.notify)) add({ provider: "codex", kind: "hooks", scope, source, name: "notify",
        description: "Provider notification command", details: JSON.stringify(config.notify, null, 2) });
    } catch { warnings.add(`Could not parse ${source}.`); }
  };
  await claudeDefinitions(claude, "user");
  const registryFile = join(claude, "plugins", "installed_plugins.json");
  const registry = await read(registryFile);
  if (registry !== undefined) {
    try {
      for (const installs of Object.values(record(record(JSON.parse(registry)).plugins))) {
        if (!Array.isArray(installs)) continue;
        for (const install of installs) {
          const plugin = record(install); const location = string(plugin.installPath);
          if (!isAbsolute(location)) continue;
          const projectPath = string(plugin.projectPath);
          if (plugin.scope !== "user" && plugin.scope !== "managed") {
            if (!cwd || !projectPath) continue;
            const path = relative(resolve(projectPath), resolve(cwd));
            if (path === ".." || path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(path)) continue;
          }
          await claudeDefinitions(location, plugin.scope === "user" || plugin.scope === "managed" ? "user" : "project");
        }
      }
    } catch { warnings.add(`Could not parse ${registryFile}.`); }
  }
  await codexDefinitions(codex, "user");
  await skills(join(home, ".agents", "skills"), "codex", "user");
  if (cwd) {
    let directory = resolve(cwd);
    try { if (!(await stat(directory)).isDirectory()) throw new Error("not a directory"); }
    catch { throw new Error("Choose an existing project directory on the Paseo host."); }
    // Provider configuration can be inherited from project ancestors.
    for (;;) {
      if (directory === home) break;
      await claudeDefinitions(join(directory, ".claude"), "project");
      await codexDefinitions(join(directory, ".codex"), "project");
      await skills(join(directory, ".agents", "skills"), "codex", "project");
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return { entries, warnings: [...warnings] };
}
