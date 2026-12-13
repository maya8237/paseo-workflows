# Paseo Workflows design

The workflow definitions are editable records in Paseo host settings. The plugin uses Paseo agents, Git worktrees, local check commands, and the GitHub and GitLab APIs.

Default runs an implementation and verification loop in an isolated worktree. Git Repair runs delivery and CI feedback using the GitHub or GitLab provider selected by the remote. A saved workflow may enable, remove, or configure its nodes. Older customized provider-specific workflows remain supported.

A run reads one settings revision. Agent instructions and library skill text travel to the chosen Paseo agent. Agents with provider skills enabled also receive the skill catalog reported by their live session. Step hooks run commands in the run checkout. Provider tool hooks are configured on the provider.

The Default workflow passes its verified tree to delivery. Delivery checks the staged tree and resulting commit before any push. The repair loop watches job results for the pushed commit and retains required job names across attempts.

## Code layout

- `index.client.tsx` and `index.server.ts` register Paseo UI and RPCs.
- `shared/builder.ts` defines the saved library, validates references, and resolves workflow nodes for the editor and runners.
- `client/` renders the builder, library, and run progress.
- `server/runs.ts` owns checkout locks, the Paseo agent lifecycle, and run state. `server/steps.ts` applies hooks, checks, and skill instructions.
- `server/isolated-runner.ts` handles the coding and review loop. `server/delivery.ts` handles branching, commits, review gates, and CI repair. `server/github.ts` and `server/gitlab.ts` own their API calls, request lookup, and job status handling. Both use the same Git operations.
