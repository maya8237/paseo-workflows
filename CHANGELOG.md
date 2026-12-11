# Changelog

## Unreleased

- Added host-wide run history, global and project-scoped workflows, and project or directory targets. Git runs default to a new worktree.
- Added an activity timeline and separate CI job status. Run times use the client’s local clock format.
- Automated commit messages and linked PR and MR workflows to the preceding successful push.
- Refreshes the request description from pushed commits and files while preserving notes.
- Pauses a workflow when its agent stops or fails, with the option to continue in the same chat.
- Fixed Codex Planner and Reviewer startup by applying read-only through the Codex sandbox.

## 0.0.1

- Added an editable workflow library with reusable Paseo agents, skills, and command hooks.
- Added isolated Default workflows and chained GitHub PR and GitLab MR workflows with review gates and optional CI repair.
- Added one-run agent customization, live Paseo chats, and provider skill discovery.
- Added a sidebar shortcut and optional pink accents for Paseo’s light and dark themes.
- Added a workflow visibility toggle for the Editor and Run pickers.
