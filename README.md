# Paseo Workflows

Design reusable coding workflows in Paseo. A workflow is a sequence of connected steps: it can ask an agent to do work, run checks, and hand the result to another workflow or on to a GitHub pull request or GitLab merge request. Use the visual editor, or ask a Paseo agent in a new supported chat to create workflows and reusable agents, customize their steps and instructions, and help manage runs and schedules. Enable **Allow agents to manage workflows** in **Workflows → Settings → Host → Agent tools** for chat editing.

## Install

Install the plugin on a Paseo 0.19 or newer daemon:

```sh
paseo plugin install github:maya8237/paseo-workflows
paseo plugin ls
```

In Paseo, open **Workflows → Editor**. Choose **More → New workflow** to start empty or duplicate an existing workflow, or select an existing workflow and customize it in the editor. Save your changes, open **Runs**, choose **New run**, then select a project and enter the task. **Settings → Project** lets each repo define JSON variables, a worktree folder, and overrides for shared agents, skills, hooks, reusable nodes, and complete workflows. **Settings → Host** holds Git integrations, the global worktree folder, agent access, and appearance. **Editor → More → Manage workflows** holds saved versions and list actions. **More → Share or import** exports a workflow with its called workflows and library dependencies. In an agent chat, the **Run with workflow** pill above the message box opens the run form for that chat’s workspace and copies your draft message into the task. Run setup offers an **Automatic mode** that avoids user questions and retries missing review verdicts; Runs offers **Request verdict** when an interactive reviewer needs another prompt. Git-based steps need Git on the daemon; PR and MR steps also need credentials for the selected provider.

## Docs and support

- [Plugin overview and setup](OVERVIEW.md)
- [Report a bug or request a feature](https://github.com/maya8237/paseo-workflows/issues)
- [Paseo plugin publishing guide](https://paseo.sh/docs/plugins/publishing)

## License

[MIT](LICENSE)
