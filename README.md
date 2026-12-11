# Paseo Workflows

Build and run workflows with Paseo agents. **Default** plans, implements, and verifies changes in an isolated worktree. **GitHub PR Repair** and **GitLab MR Repair** commit changes, open a pull or merge request, and can repair failing CI jobs. Chain them when you want one run from task to passing CI.

## Install

Use Paseo 0.19 or newer. Enable plugins in the target daemon and install from GitHub.

```sh
paseo plugin install github:maya8237/paseo-workflows
paseo plugin ls
```

Choose **Workflows** in the Paseo sidebar and select a workspace, or open a workspace and choose **Open Workflow Builder** in Command Center. Both open the workspace’s Workflows tab. The editor uses Paseo’s light and dark theme surfaces and neutral controls. Enable **Pink accents** in the plugin’s appearance settings to tint outlines and controls on this device. The plugin runs commands on the daemon machine with the daemon user's access.

## Edit and run

- **Editor** shows the connected steps. Select a step to change its agent, check commands, or before and after hooks. Add, remove, duplicate, rename, or disable workflows. Choose Default, GitHub PR Repair, or GitLab MR Repair when you add a workflow. In an existing library, add GitHub PR Repair from **New workflow → Add GitHub workflow**.
- **Library** manages reusable agents, skills, and hooks. Choose **Agents → + Add agent** to pick a provider, one of its models, and an execution mode. Add agent instructions and skills, then assign the agent to a step in the editor. Replace or detach a reference before deleting its library entry.
- **Save changes** writes the draft to Paseo host settings. Runs use the saved revision at launch. Open **Run** to enter a task or choose CI jobs, start, view progress, and stop.
- Commands take an executable, one argument per line, and a timeout. Hooks run before or after the workflow step that references them. An unsuccessful hook stops the run. Review hook and check commands before enabling them.

To declutter the Editor and Run pickers, open a workflow’s **Workflow settings**, turn on **Hide from workflow picker**, and save. **Show hidden** reveals hidden workflows so you can still edit or run them. Enabled hidden workflows remain callable.

## Skills

In an agent’s settings, enable **Include all provider skills** to discover the skills reported by its selected provider when the agent starts. The agent receives their names and descriptions and can load relevant skills through the provider. You can also check **Library skills** to include reusable instructions you wrote in **Library → Skills**.

## Watch and customize agents

In **Run**, choose an agent under **Customize agents for this run** to change its model, provider, mode, instructions, or skill settings for the next launch. The library keeps its saved settings.

Once the run creates an agent, choose **Open chat** under **Agent chats** to follow its live output, handle permission requests, or steer using the controls available for its provider. Stopping an agent’s current turn stops the workflow. Use **Stop run** to cancel the workflow from the Run tab.

## Call another workflow

In **Editor**, select the calling workflow, choose **Add step → Call workflow**, pick the target, then save. The target starts after the calling workflow's other steps succeed. It uses the same checkout and run inputs. Use **Run** on the calling workflow to enter the task or select jobs needed by any workflow in the chain. A failed child stops the run. Turning off the call step or its target skips the call.

For example, select **Default → Add step → Call workflow**, pick **GitHub PR Repair** or **GitLab MR Repair**, and save. The called workflow can commit, open the PR or MR, and watch CI in Default’s isolated worktree. Let one workflow handle delivery in the chain.

## Default workflow

Starts in an isolated worktree from the current commit. Set a task in **Run** and configure your lint, test, or build commands in **Run checks**. Plan, implement, check, review, and fix are individually editable. A blocked review or failed check sends feedback to the next round, up to the configured limit. **Final checks** reuses the check commands if it has no commands of its own. Steps with no commands are reported as skipped. The workflow commits only the verified tree when Commit is enabled. Enable Push, PR/MR creation, and CI watching as needed. Default selects GitHub for github.com remotes and GitLab for other configured remotes. The run displays the worktree location for inspection.

The runner requires a clean source checkout to create an isolated worktree. It starts from the current commit and keeps the worktree for inspection.

## PR and MR repair

Start **GitHub PR Repair** or **GitLab MR Repair** in the active checkout, or call it from Default. Configure Git credentials on the daemon. Set the matching API token in the daemon environment.

- **GitHub.com** uses `GITHUB_TOKEN` or `GH_TOKEN`. A fine-grained token needs **Actions: Read** to watch jobs and **Pull requests: Read and write** to open a PR. **Checks: Read** lets repair agents receive check annotations along with failed step names, job links, and available log excerpts.
- **GitLab** uses `GITLAB_TOKEN`. Give the token access to CI and merge requests and use the `api` scope for MR creation. For a self-managed instance, set `GITLAB_HOST` to its HTTPS hostname and port if needed.

**Branch from default** creates a feature branch before committing, pushing, or opening a PR or MR from the default branch. **Code review** runs the configured Paseo reviewer before each push and each repair. Each push requires an explicit approval when review is enabled.

**Watch CI jobs** accepts exact names, one per line. Leave it blank to watch all jobs. GitHub watches Actions jobs for the pushed branch and commit, including jobs triggered by opening a PR. GitLab prefers MR pipelines for the pushed source commit and falls back to the branch pipeline after 30 seconds. Selected jobs must succeed. Skipped and cancelled jobs may require attention.

Turn on **Fix findings** to enable automatic repair with the configured Paseo agent. It requires **Commit**, **Push**, and **Watch CI jobs**. The agent’s changes are committed, reviewed, pushed, and checked again. A job that disappears after a failed round remains required. The run stops when the requested jobs pass, a limit is reached, a stage fails, or you stop it.

Workflow settings persist across restarts. Run progress is held in memory while the daemon is active.

## Data and access

Git commands, hooks, and checks run in the chosen checkout on the Paseo daemon. The plugin creates worktrees under the daemon’s temporary directory and keeps them for inspection. Hook commands run with the daemon user’s permissions, so only enable commands you trust.

The configured agent provider receives workflow prompts, selected skills, and relevant check output or CI diagnostics. The daemon calls GitHub’s API at `api.github.com` or the configured GitLab host to find requests and read CI status. GitHub job logs may download from GitHub Actions log storage using a time-limited URL. Git pushes use the configured Git remote. The plugin sends no telemetry and installs no software at runtime.

## Troubleshooting

- If **Workflows** is missing, check `paseo plugin ls paseo-workflows` on the workspace’s host and enable it there. Find load errors with `paseo plugin logs paseo-workflows`.
- If a push fails, check that the daemon can authenticate to the Git remote and that the remote accepts the branch. The API token and Git credentials are configured separately.
- If a request or job API call returns HTTP 401 or 403, check the token and repository access. If jobs are missing, check that CI was triggered for the pushed commit and that the names match, including matrix suffixes.
- On Windows, configure checks and hooks with an executable such as `node.exe` or `powershell.exe` and pass the script as an argument.
- If a workflow is waiting for an agent, open its chat to see pending permissions or provider errors. The Run tab links to the current PR or MR and CI run.
