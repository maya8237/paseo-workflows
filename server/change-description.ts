import { setTimeout as sleep } from "node:timers/promises";
import { git } from "./git";

const start = "<!-- paseo-workflows:description:start -->";
const end = "<!-- paseo-workflows:description:end -->";

export function updateManagedDescription(existing: string, summary: string) {
  const block = [start, summary, end].join("\n");
  const markers = [...existing.matchAll(/^<!-- paseo-workflows:description:(?:start|end) -->\r?$/gm)];
  if (!markers.length) return existing ? `${existing}\n\n${block}` : block;
  const [first, last] = markers;
  if (markers.length !== 2 || first[0].trimEnd() !== start || last[0].trimEnd() !== end) {
    throw new Error("The description has incomplete or duplicate Paseo Workflows markers.");
  }
  return existing.slice(0, first.index) + block + existing.slice(last.index + end.length);
}

export async function refreshManagedDescription(
  sha: string, summary: string, signal: AbortSignal,
  read: () => Promise<{ body: string | null; sha: string | null; open: boolean }>,
  write: (body: string) => Promise<unknown>,
) {
  // The request may lag behind Git immediately after a push.
  for (const delay of [0, 500, 1000, 2000]) {
    if (delay) await sleep(delay, undefined, { signal });
    const request = await read();
    if (!request.open) throw new Error("The request is no longer open.");
    if (request.sha !== sha) continue;
    if (request.body !== null && typeof request.body !== "string") throw new Error("The current description is unavailable.");
    const description = updateManagedDescription(request.body ?? "", summary);
    if (description === request.body) return false;
    await write(description);
    return true;
  }
  throw new Error("The request head does not match this push.");
}

// Inline code keeps repository text from turning into mentions, links, or HTML.
function code(text: string) {
  const value = text.slice(0, 250).replace(/[\s\u0001-\u001f\u007f]+/g, " ").trim();
  const ticks = Math.max(0, ...(value.match(/`+/g) ?? []).map(match => match.length));
  const fence = "`".repeat(ticks + 1);
  return `${fence} ${value} ${fence}`;
}

export async function summarizePushedChanges(
  cwd: string, signal: AbortSignal, remote: string, branch: string, target: string, sha: string,
) {
  const g = (...args: string[]) => git(cwd, signal, ...args);
  const sourceRef = `refs/heads/${branch}`;
  const targetRef = `refs/heads/${target}`;
  const refs = new Map((await g("ls-remote", "--exit-code", "--", remote, sourceRef, targetRef))
    .split("\n").map(line => {
      const [oid, ref] = line.split("\t");
      return [ref, oid];
    }));
  if (refs.get(sourceRef) !== sha) throw new Error("The remote branch no longer points to this commit.");
  const targetSha = refs.get(targetRef);
  if (!targetSha) throw new Error("The target branch is unavailable.");
  await g("fetch", "--no-tags", "--no-write-fetch-head", "--", remote, targetSha);
  const base = await g("merge-base", targetSha, sha);
  const limit = 15;
  const [log, diff] = await Promise.all([
    g("log", "--no-show-signature", "--format=%h %s", "-n", String(limit + 1), `${base}..${sha}`, "--"),
    g("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-relative", "--ignore-submodules=none",
      "--name-only", "-z", base, sha, "--"),
  ]);
  const commits = log ? log.split("\n") : [];
  const files = diff.split("\0").filter(Boolean);
  const lines = ["### Changes pushed by Paseo Workflows", "", `Latest commit ${code(sha.slice(0, 12))}`];
  if (commits.length) {
    lines.push("", "**Commits**", ...commits.slice(0, limit).map(commit => `- ${code(commit)}`));
    if (commits.length > limit) lines.push("- Earlier commits are in the request’s commit list.");
  }
  if (files.length) {
    lines.push("", `**Files changed (${files.length})**`, ...files.slice(0, limit).map(file => `- ${code(file)}`));
    if (files.length > limit) lines.push(`- ${files.length - limit} more files are in the request’s diff.`);
  } else {
    lines.push("", "The pushed tree has no file changes against the target branch.");
  }
  return lines.join("\n");
}
