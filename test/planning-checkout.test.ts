import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { createPlanningCheckout } from "../server/planning-checkout";

const exec = promisify(execFile);

test("Planner copy sees current files but cannot change the workflow checkout", async t => {
  const root = await mkdtemp(join(tmpdir(), "paseo-planning-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.com");
  await mkdir(join(root, "app"));
  await writeFile(join(root, "app", "task.txt"), "original");
  await writeFile(join(root, "deleted.txt"), "old");
  await git("add", "-A");
  await git("commit", "-m", "Initial");
  await writeFile(join(root, "app", "task.txt"), "current edits");
  await writeFile(join(root, "app", "new.txt"), "new file");
  await rm(join(root, "deleted.txt"));

  const copy = await createPlanningCheckout(join(root, "app"), new AbortController().signal);
  try {
    assert.equal(await readFile(join(copy.directory, "task.txt"), "utf8"), "current edits");
    assert.equal(await readFile(join(copy.directory, "new.txt"), "utf8"), "new file");
    await assert.rejects(readFile(join(copy.directory, "..", "deleted.txt")), { code: "ENOENT" });
    await writeFile(join(copy.directory, "task.txt"), "accidental implementation");
    assert.equal(await readFile(join(root, "app", "task.txt"), "utf8"), "current edits");
    await assert.rejects(copy.verifyUnchanged(), /planner changed its isolated checkout/);
  } finally { await copy.dispose(); }
});
