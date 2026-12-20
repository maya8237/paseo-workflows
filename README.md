# Paseo Workflows

Turn a task into a visual workflow of Paseo agents, checks, decisions, and reusable steps. Connect nodes in the editor, run or schedule the flow, and open each agent's chat as it works. Agents can use any MCP tools configured in their selected provider, whether the task starts from Jira, Confluence, or another service. Ask a Paseo agent to help build and edit workflows by enabling **Allow agents to manage workflows** in **Workflows → Settings → Host → Agent tools**.

## See it in Paseo

![The Default workflow in the visual editor](assets/workflow-editor.png)

![A workflow running with a Planner agent and an Open chat action](assets/workflow-run.png)

![The running Planner's Paseo chat](assets/workflow-agent-chat.png)

## Install

Install the plugin on a Paseo 0.19 or newer daemon:

```sh
paseo plugin install github:maya8237/paseo-workflows
paseo plugin ls
```

In Paseo, open **Workflows → Editor**. Choose **More → New workflow** to start empty or duplicate an existing workflow, or select an existing workflow and customize it in the editor. Save your changes, open **Runs**, choose **New run**, then select a project and enter the task. **Settings → Project** lets each repo define JSON variables, a worktree folder, and overrides for shared agents, skills, hooks, reusable nodes, and complete workflows. **Settings → Host** holds Git integrations, the global worktree folder, agent access, and appearance. **Editor → More → Manage workflows** holds saved versions and list actions. **More → Share or import** exports a workflow with its called workflows and library dependencies. In an agent chat, the **Run with workflow** pill above the message box opens the run form for that chat’s workspace and copies your draft message into the task. Run setup offers an **Automatic mode** that avoids user questions and retries missing review verdicts; Runs offers **Request verdict** when an interactive reviewer needs another prompt. Git-based steps need Git on the daemon; PR and MR steps also need credentials for the selected provider.

In a node's **Connections**, set **On failure → Continue to next node** when a failed check or optional step should be recorded but should not stop the workflow. The normal Next connection decides what runs afterward. New runs use the selected checkout and reuse its Paseo workspace; choose **New worktree** when you want a separate checkout. The Planner uses its configured provider permission mode and receives planning-only instructions. The runner stops if it changes the checkout during planning.

## Docs and support

- [Plugin overview and setup](OVERVIEW.md)
- [Feature reference](docs/REFERENCE.md)
- [Report a bug or request a feature](https://github.com/maya8237/paseo-workflows/issues)
- [Paseo plugin publishing guide](https://paseo.sh/docs/plugins/publishing)

## License

[MIT](LICENSE)
