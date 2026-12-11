import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { withoutForgeTokens } from "./forge";

const exec = promisify(execFile);

export async function git(cwd: string, signal: AbortSignal, ...args: string[]) {
  return gitWithEnv(cwd, signal, {}, ...args);
}

export async function gitWithEnv(cwd: string, signal: AbortSignal, env: NodeJS.ProcessEnv, ...args: string[]) {
  signal.throwIfAborted();
  try {
    const { stdout } = await exec("git", args, {
      cwd, signal, timeout: 120_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, ...env, ...withoutForgeTokens, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout.trim();
  } catch {
    signal.throwIfAborted();
    throw new Error(`git ${args[0]} failed. Check the workspace, Git credentials, and branch state.`);
  }
}
