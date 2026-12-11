# Paseo Workflows

Build and run workflows with Paseo agents. **Default** plans, implements, and verifies changes. **GitHub PR Repair** and **GitLab MR Repair** open a pull or merge request and can repair failing CI jobs. Chain them when you want one run from task to passing CI.

## Install

Use Paseo 0.19 or newer. Enable plugins in the target daemon and install from GitHub.

```sh
paseo plugin install github:maya8237/paseo-workflows
paseo plugin ls
```

Choose **Workflows** in the Paseo sidebar to see active and recent runs across the host. From a workspace, **Open Workflow Builder** in Command Center opens the editor and gives you the option to run in that checkout. The editor uses Paseo’s light and dark theme surfaces and neutral controls. Enable **Pink accents** in the plugin’s appearance settings to tint outlines and controls on this device. The plugin runs commands on the daemon machine with the daemon user's access.

## Edit and run

- **Editor** shows the connected steps. Select a step to change its agent, check commands, or before and after hooks. Add, remove, duplicate, rename, or disable workflows. Choose Default, GitHub PR Repair, or GitLab MR Repair when you add a workflow. In an existing library, add GitHub PR Repair from **New workflow → Add GitHub workflow**.
- **Library** manages reusable agents, skills, and hooks. Choose **Agents → + Add agent** to pick a provider, one of its models, and an execution mode. Add agent instructions and skills, then assign the agent to a step in the editor. Replace or detach a reference before deleting its library entry.
- Workflows are global on the host by default. Use **Workflow settings → Available in → Paseo project** to restrict a workflow to one project. Global workflows can run in any project or directory. A project workflow can call global workflows and workflows scoped to the same project.
- **Save changes** writes the draft to Paseo host settings. Select **New run** to choose a project or enter an absolute directory path on the host. Git runs default to **New worktree** from the selected checkout’s current commit. Choose **Current checkout** to use an existing branch or worktree. Commit messages are generated automatically. You can override the PR or MR title in **Delivery options**.
- Commands take an executable, one argument per line, and a timeout. Hooks run before or after the workflow step that references them. An unsuccessful hook stops the run. Review hook and check commands before enabling them.

To declutter the Editor and Run pickers, open a workflow’s **Workflow settings**, turn on **Hide from workflow picker**, and save. **Show hidden** reveals hidden workflows so you can still edit or run them. Enabled hidden workflows remain callable.

## Skills

In an agent’s settings, enable **Include all provider skills** to discover the skills reported by its selected provider when the agent starts. The agent receives their names and descriptions and can load relevant skills through the provider. You can also check **Library skills** to include reusable instructions you wrote in **Library → Skills**.

## Watch and customize agents

When setting up a run, choose an agent under **Customize agents for this run** to change its model, provider, mode, instructions, or skill settings for that launch. The library keeps its saved settings.

Once the run creates an agent, choose **Open chat** under **Active agents** to follow its live output, handle permission requests, or steer using the controls available for its provider. If a turn stops or fails, the run waits. Use **Continue in chat** to adjust the agent or send new instructions. The workflow moves on after a successful turn in that same chat. Use **Stop run** to cancel the whole run. Select a run to see its timeline, CI job statuses, and earlier agent chats. Expand **Technical details** to see checkout paths and diagnostic output.

## Call another workflow

In **Editor**, select the calling workflow, choose **Add step → Call workflow**, pick the target, then save. The target starts after the calling workflow's other steps succeed. It uses the same checkout and run inputs. Use **New run** on the calling workflow to enter the task or select jobs needed by any workflow in the chain. A failed child stops the run. Turning off the call step or its target skips the call.

For example, enable **Commit** and **Push** in Default, then add **Call workflow** and choose **GitHub PR Repair** or **GitLab MR Repair**. After Default pushes, the called workflow uses that commit to open or reuse the PR or MR and watch CI. Each successful repair creates its own commit and goes through review and push again when those steps are enabled.

## Default workflow

Set a task when starting a run and configure your lint, test, or build commands in **Run checks**. Plan, implement, check, review, and fix are individually editable. A blocked review or failed check sends feedback to the next round, up to the configured limit. **Final checks** reuses the check commands if it has no commands of its own. Steps with no commands are reported as skipped. The workflow commits only the verified tree when Commit is enabled. Enable Push and PR/MR creation as needed. Default selects GitHub for github.com remotes and GitLab for other configured remotes.

Default requires a clean working tree in **Current checkout** mode. **New worktree** keeps edits in a separate checkout that you can inspect after the run. In a plain folder, Default edits the selected folder in place. Turn off Commit and other Git delivery steps before launching there.

## PR and MR repair

Start **GitHub PR Repair** or **GitLab MR Repair** on its own, or call it after a push from Default. For an existing PR or MR, choose **Current checkout** on its branch. Configure Git credentials on the daemon and set the matching API token in the daemon environment.

- **GitHub.com** uses `GITHUB_TOKEN` or `GH_TOKEN`. A fine-grained token needs **Actions: Read** to watch jobs and **Pull requests: Read and write** to open a PR. **Checks: Read** lets repair agents receive check annotations along with failed step names, job links, and available log excerpts.
- **GitLab** uses `GITLAB_TOKEN`. Give the token access to CI and merge requests and use the `api` scope for MR creation. For a self-managed instance, set `GITLAB_HOST` to its HTTPS hostname and port if needed.

**Branch from default** creates a feature branch before committing, pushing, or opening a PR or MR from the default branch. **Code review** runs the configured Paseo reviewer before each push and each repair. Each push requires an explicit approval when review is enabled.

When a workflow opens or reuses a request, it updates a **Changes pushed by Paseo Workflows** section from the remote branch’s commit history and changed files. Successful repair pushes refresh the same section. Other description text is preserved. Turn the feature off in **Workflow settings**. Updates require permission to edit the request. Update failures appear in the run’s technical details.

**Watch CI jobs** accepts exact names, one per line. Leave it blank to watch all jobs. GitHub watches Actions jobs for the pushed branch and commit, including jobs triggered by opening a PR. GitLab prefers MR pipelines for the pushed source commit and falls back to the branch pipeline after 30 seconds. Selected jobs must succeed. Skipped and cancelled jobs may require attention.

Turn on **Fix findings** to enable automatic repair with the configured Paseo agent. It requires **Commit**, **Push**, and **Watch CI jobs**. The agent’s changes are committed, reviewed, pushed, and checked again. A job that disappears after a failed round remains required. The run stops when the requested jobs pass, a limit is reached, a stage fails, or you stop it.

Workflow settings and recent run history persist across restarts. The host retains up to 100 recent runs, including activity and links. A reload or restart interrupts active runs.

## Data and access

Git commands, hooks, and checks run in the chosen checkout on the Paseo daemon. The plugin creates worktrees under the daemon’s temporary directory and keeps them for inspection. It stores run summaries, target paths, activity, and links in `plugin-data/paseo-workflows/runs.json` under the daemon’s Paseo home. Hook commands run with the daemon user’s permissions, so only enable commands you trust.

The configured agent provider receives workflow prompts, selected skills, and relevant check output or CI diagnostics. The daemon calls GitHub’s API at `api.github.com` or the configured GitLab host to find requests and read CI status. GitHub job logs may download from GitHub Actions log storage using a time-limited URL. Git pushes use the configured Git remote. The plugin sends no telemetry and installs no software at runtime.

## Troubleshooting

- If **Workflows** is missing, check `paseo plugin ls paseo-workflows` on the workspace’s host and enable it there. Find load errors with `paseo plugin logs paseo-workflows`.
- If a push fails, check that the daemon can authenticate to the Git remote and that the remote accepts the branch. The API token and Git credentials are configured separately.
- If a request or job API call returns HTTP 401 or 403, check the token and repository access. If jobs are missing, check that CI was triggered for the pushed commit and that the names match, including matrix suffixes.
- On Windows, configure checks and hooks with an executable such as `node.exe` or `powershell.exe` and pass the script as an argument.
- If a workflow is waiting for an agent, open its chat to see pending permissions or provider errors. Select the run in **Runs** for its PR or MR and CI links.
