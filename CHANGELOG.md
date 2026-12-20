# Changelog

## 0.0.9

- Keep the Planner focused on planning while honoring the selected agent permission mode, including bypass permissions in Automatic mode.
- Allow a workflow node to continue to the next node when it fails.
- Run in the current checkout by default and reuse its Paseo workspace; creating a separate worktree remains optional.

## 0.0.8

- Present workflows, reusable agents, and provider MCP tools as the plugin's main capabilities.
- Lead the listing with the Default workflow and show a live run and its agent chat.
- Keep Git Repair as an optional example and move detailed feature notes to a reference page.

## 0.0.7

- Update the Paseo plugin SDK to 0.22.0 and support workspaces without a project.
- Respect the host's agent tool and prompt capabilities when opening management chats.

## 0.0.4

- Show the Git Repair delivery and CI repair steps in the editor, with direct access to each step's settings.
- Replace the registry screenshots with current captures of the workflow editor and Git Repair.
- Explain how Paseo agents can help create and customize workflows and reusable agents.

## 0.0.3

- Added connected workflow editing with custom agent nodes, reusable skills and hooks, branching, retries, copy and paste, and clear success and failure paths.
- Added optional Jira and Confluence setup, generic MCP fetching, required run inputs, and workflow calls that pass fetched context into Default.
- Combined run and schedule setup, added one-time scheduling, and made workflow lists alphabetical.
- Unified GitHub and GitLab repair into Git Repair and preserved edited workflows during catalog upgrades.
- Added native provider agent, skill, and hook discovery with reload controls, plus broader workflow tools for agents.

## 0.0.2

- Updated the plugin overview, setup guidance, and editor screenshots.
- Added host-wide run history, global and project-scoped workflows, and project or directory targets. Git runs default to a new worktree.
- Added an activity timeline and separate CI job status. Run times use the client’s local clock format.
- Automated commit messages and linked PR and MR workflows to the preceding successful push.
- Refreshes the request description from pushed commits and files while preserving notes.
- Pauses a workflow when its agent stops or fails, with the option to continue in the same chat.
- Fixed Codex Planner and Reviewer startup by applying read-only through the Codex sandbox.
- Added host-wide switches and API-token status for GitHub and GitLab in Plugin Settings.
- Used neutral workflow arrows across diagrams and kept pink accents for active step details.
- Added If checks after Implement, same-chat retries for required failures, and Execute step in a temporary worktree.
- Added native Paseo tools for editing the workflow library and controlling runs from chat.
- Updated dark surfaces and added muted green and red switch tracks with visible On and Off labels.
- Added `GITHUB_PERSONAL_ACCESS_TOKEN` and `GITLAB_PERSONAL_ACCESS_TOKEN` as API token fallbacks.
- Reused Paseo's standard GitHub and GitLab CLI credentials before checking personal access token aliases.
- Added resume for cancelled runs with a saved checkpoint and clearer Codex sign-in errors.
- Added searchable workflow pickers, workflow creation and editing, and bulk visibility and deletion controls in Plugin Settings.

## 0.0.1

- Added an editable workflow library with reusable Paseo agents, skills, and command hooks.
- Added isolated Default workflows and chained GitHub PR and GitLab MR workflows with review gates and optional CI repair.
- Added one-run agent customization, live Paseo chats, and provider skill discovery.
- Added a sidebar shortcut and optional pink accents for Paseo’s light and dark themes.
- Added a workflow visibility toggle for the Editor and Run pickers.
