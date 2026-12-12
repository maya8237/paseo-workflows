# Fetch an item, then call Default

Configure an MCP server for your reference service in the Codex or Claude provider used by Paseo. Verify its tools are available in a workflow agent session. The plugin does not configure those servers or guarantee that a provider loads an external MCP configuration.

Create a task workflow with only two enabled steps:

1. **Fetch context**, assigned to the generic **Fetcher** agent.
2. **Call workflow**, targeting **Default**.

The Fetcher instructions are under **Library → Agents → Fetcher** and appear in the step inspector. It uses suitable available MCP tools, reads the requested item, and returns only structured context. It never plans, implements, writes files, or changes remote services.

In **Workflow settings → Run inputs**, add a required input named **Item ID or search**. Its instructions can say “Jira key such as PROJ-123, a merge request URL, or a query identifying the newest issue.” For an MR-specific workflow, you can instead add required **Project** and **MR number** fields. These are user-defined workflow fields; no service-specific behavior is built into the runner.

Starting the workflow displays its required fields. Supply an item, optionally add a task such as “Implement the requested change”, and choose an isolated worktree. An example fetch response is:

```json
{
  "source": "Jira",
  "id": "PROJ-123",
  "title": "Update greeting",
  "description": "Make greeting.js return Hello from Jira.",
  "url": "https://company.example/browse/PROJ-123"
}
```

Default receives both user inputs and fetched context during planning, implementation, and review. Configure meaningful check commands in Default. For a local-only sample, disable its Git delivery and outgoing Call step. For delivery, keep the desired GitHub/GitLab routing and configure daemon credentials independently of provider MCPs.

Run activity should show **Fetch context**, the fetched item ID, **Call workflow**, **Started Default**, then Default’s planning, implementation, checks, and review. Empty results or malformed JSON stop before Default. Fetched context persists across reload and resume. Retrying a fetch replaces that workflow’s prior context.

To start through the plugin’s agent tool, read the catalog to get the workflow and input IDs, then supply namespaced values:

```json
{
  "workflowId": "fetch-item",
  "target": { "kind": "directory", "path": "/path/to/project" },
  "parameters": { "fetch-item.item": "PROJ-123" },
  "objective": "Implement the fetched request"
}
```

Scheduled runs store these same parameters. Agents automatically receive tool descriptions and discovery guidance; they can call `paseo_workflows_read_configuration` for current configuration. Users do not need to select tools.

Automated tests use the real workflow runner, Git worktrees, command checks, inputs, and workflow calls. Provider MCP calls and model replies are scripted; they do not verify a live external service or provider login:

```sh
npx tsx --test test/fetch-workflow.test.ts test/workflow-inputs.test.ts
```
