# Build a workflow for the way you work

Paseo Workflows turns a task into a connected flow of agents, checks, decisions, and reusable steps. Start with the included Default workflow to plan, implement, verify, and review a change. Edit the graph to choose what happens next, route failures, repeat a step with a limit, or call another workflow. You can start with an empty workflow or duplicate one you already use.

Each agent works in a Paseo chat. Open that chat from a run to follow its progress, answer a question, or steer its work. Run a workflow now, rerun it with the same or changed inputs, or schedule it from the same form. Run activity shows the current step, agent chats, results, and any action that needs you. Automatic mode can make reasonable choices without questions and retry a missing review verdict.

## Connect the tools you already use

Workflow agents can use **any MCP tools configured in their selected Paseo provider**. A fetch step can read a Jira issue, a Confluence page, a GitLab merge request, or another source your provider can access. Add a required input such as an issue key or page URL, let the Fetcher return its ID and description, then call Default or another workflow with that context. The plugin keeps the provider's MCP configuration; it does not require a service-specific adapter or store those service credentials. Missing tools or invalid fetched context stop the run before later steps act on guessed data.

The agent, skill, hook, and reusable node libraries let you build common parts once and use them in multiple workflows. A custom node can run an existing agent, commands, or both. Each workflow copy can have its own instructions and before or after hooks. You can also use an agent in a regular Paseo chat to create workflows, edit nodes and instructions, or manage runs and schedules after enabling **Allow agents to manage workflows** in **Workflows → Settings → Host → Agent tools**. Provider skills, agents, and hooks can be inspected under **Library → From providers**; **Reload providers** rereads their files.

## Adapt and share

Define run inputs to ask for the values a workflow needs before it starts. Scope a workflow to one Paseo project, or keep it available everywhere. Project settings can override complete workflows, agents, skills, hooks, and reusable nodes without changing their shared versions. A JSON variable dictionary supplies `{{project.key}}` values to prompts and commands; these values are task configuration, not secret storage. Export or import a workflow with the called workflows and library definitions it depends on.

GitHub and GitLab delivery is available when you want it. The included Git Repair workflow can branch, commit, review, push, open or reuse a pull or merge request, watch CI, and retry a failed job. Default can route to it when the selected Git remote has an enabled integration and credentials; otherwise Default stays local. Git delivery and CI repair are optional steps in a wider workflow, and pushes can require approval.

Get started in **Workflows → Editor**. Select Default to see its graph, then use **Run workflow** to choose a location and enter a task. In a regular agent chat, **Run with workflow** above the composer opens the same run form with your draft task. For a fetch-first example, see [Fetch an item, then call Default](docs/FETCH-WORKFLOW.md). For installation and setup, see [README](README.md). [Feature reference](docs/REFERENCE.md) covers the detailed settings and behavior.
