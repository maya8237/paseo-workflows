import { constants } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { git, gitWithEnv, repositoryRoot } from "./git";
import { WorkflowInvariantError } from "./invariant-error";

// A Planner may use the user's bypass permission mode, so give it a disposable
// copy of the checkout. Its tools can inspect the same files without editing
// the working checkout that later workflow nodes will use.
export async function createPlanningCheckout(cwd: string, signal: AbortSignal) {
  const root = await repositoryRoot(cwd, signal);
  const source = root ?? cwd;
  const parent = await mkdtemp(join(tmpdir(), "paseo-plan-"));
  const checkout = join(parent, "checkout");
  let worktree = false;
  try {
    if (root) {
      await git(root, signal, "worktree", "add", "--detach", checkout, "HEAD");
      worktree = true;
    }
    await cp(source, checkout, { recursive: true, force: true, mode: constants.COPYFILE_FICLONE,
      filter: path => path === source || relative(source, path).split(sep).every(part => part !== ".git") });
    if (root) {
      // cp overlays changed and untracked files. Remove tracked files deleted
      // in the source so the Planner sees the same checkout state.
      const deleted = await git(root, signal, "diff", "--name-only", "--diff-filter=D", "-z", "HEAD");
      for (const path of deleted.split("\0").filter(Boolean)) {
        const target = resolve(checkout, path);
        if (target.startsWith(`${checkout}${sep}`)) await rm(target, { recursive: true, force: true });
      }
    }
    const index = { GIT_INDEX_FILE: join(parent, "index") };
    const tree = async () => {
      await gitWithEnv(checkout, signal, index, "read-tree", "HEAD");
      await gitWithEnv(checkout, signal, index, "add", "-A", "--", ":/");
      return gitWithEnv(checkout, signal, index, "write-tree");
    };
    const baseline = root ? {
      head: await git(checkout, signal, "rev-parse", "HEAD"),
      branch: await git(checkout, signal, "rev-parse", "--abbrev-ref", "HEAD"),
      tree: await tree(),
    } : undefined;
    return {
      directory: root ? join(checkout, relative(root, cwd)) : checkout,
      async verifyUnchanged() {
        if (!baseline) return;
        if (await git(checkout, signal, "rev-parse", "HEAD") !== baseline.head ||
          await git(checkout, signal, "rev-parse", "--abbrev-ref", "HEAD") !== baseline.branch ||
          await tree() !== baseline.tree) {
          throw new WorkflowInvariantError("The planner changed its isolated checkout or branch. Its edits were discarded.");
        }
      },
      async dispose() {
        if (worktree) await git(root!, new AbortController().signal, "worktree", "remove", "--force", checkout).catch(() => {});
        await rm(parent, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (worktree) await git(root!, new AbortController().signal, "worktree", "remove", "--force", checkout).catch(() => {});
    await rm(parent, { recursive: true, force: true });
    throw error;
  }
}
