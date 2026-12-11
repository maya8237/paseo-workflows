Paseo Workflows lets you build and run coding workflows with your Paseo agents. Use Default to plan, make changes, and run your checks in an isolated Git worktree. Use GitHub PR Repair or GitLab MR Repair to deliver a change and fix failing CI jobs. Default can call either workflow after local checks pass.

Edit the workflow in the canvas and reuse agents, skills, and command hooks from the library. You can customize an agent for one run and open its Paseo chat to follow progress or steer it. Individual steps and automatic repair can be switched off. Hide workflows from the picker while keeping them available to call.

Use Paseo 0.19 or newer and Git on the daemon. For PR and MR workflows, configure Git credentials on the Paseo daemon. GitHub.com uses `GITHUB_TOKEN` or `GH_TOKEN`, and GitLab uses `GITLAB_TOKEN`. Choose exact job names or watch all jobs for the pushed commit. When review is enabled, a Paseo reviewer checks each proposed repair and approves each push. CI repair provides the agent with available diagnostics from failing jobs.

Workflow hooks and checks execute on the daemon in the workflow checkout. Prompts and relevant check or job diagnostics go to the agent provider you select. The daemon contacts the configured forge to open PRs or MRs and read CI results. The editor follows Paseo’s light and dark themes. Pink accents are an optional device setting.
