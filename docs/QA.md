# Plugin QA — 2026-12-12

Independent QA baseline: `9aea3e2` on `feat/jira-confluence-integrations`.

Initial baseline: TypeScript, ESLint, and all 47 tests passed. After the first QA fixes and unified run/schedule UI, `npm run check` passed all **49 tests** (`/workspace/scratch/qa-unified-check.log`). Final validation after scope and atomic-enable fixes: `npm run check` passed TypeScript, ESLint, and all **50 tests** (`/workspace/scratch/qa-final-check.log`). No live service credentials, model turns, pushes, or external changes were used.

## Coverage

| Area | Evidence |
| --- | --- |
| Empty/Default/Git templates, step ordering, calls and provider fallback | Automated routing and delivery tests; source review |
| Catalog edits, shared agents/skills/hooks, revision conflicts, history and restore | Automated catalog/MCP/history tests; source review |
| Required inputs, namespacing, defaults, rejection before agents start | Automated input tests; actual required field visible in run setup |
| Generic fetching and context passed into Default planning, implementation and review | Automated real runner/worktree/check tests with scripted provider MCP/model replies |
| Git delivery, description updates, push approval, CI repair | Automated delivery tests using temporary repositories and scripted service responses |
| Stop, paused agents, continuation, reload and resume | Automated delivery/If/checkpoint tests |
| One-time/daily/weekly schedules, DST, missed occurrences and persistence | Automated schedule tests; source review of creation UI |
| Management tool discovery and schemas, native MCP preservation, credential privacy | Automated MCP tests |
| Library and agent editing usability | Actual desktop: Fetcher selection displays provider/model/mode and agent instructions; dropdowns compact |
| Editor-to-run usability | Actual desktop: Run workflow beside selector opens run setup with the same workflow selected, called Default and required input visible |

Desktop browser control entry point failed with `the gaas-browser node_repl sandbox cannot be disabled`. Native Sky controls and desktop screenshots were used instead. Screenshots are `/workspace/scratch/qa-fetcher.png`, `/workspace/scratch/qa-editor.png`, and `/workspace/scratch/qa-run-setup.png`. No edits were saved during desktop QA, and no workflow run was launched there.

## Resolved findings

| Finding | Correction and evidence |
| --- | --- |
| Optional blank inputs made Task appear optional | Run setup now bases optional Task on resolved nonempty values, matching runtime validation. Source reviewed. |
| Workflow deletion ignored Switch callers | Caller detection includes direct targets and every provider/fallback route. Source reviewed. |
| Schedules accepted missing required inputs | Save and enable validate the union of routed workflow inputs. Regression test rejects omitted values before saving/enabling. |
| Scheduled parameters disappeared after restart | Persistence reuses the complete schedule schema. Regression roundtrips parameters, title, remote, jobs, timeout, and agent overrides. |
| Blank scheduled Task was stricter than immediate runs | Schedules accept blank Task when resolved inputs provide task data, or when the chain has no coding task workflow. Tested through actual plugin handlers. |
| Enabled checks had no configured commands | Run setup now warns that automatic check commands are missing. Source reviewed. |
| Fetch-only canvas called retrieval “VERIFICATION” | Main task lane now reads WORKFLOW STEPS. Source reviewed. |
| Project-scoped workspace schedule lost project scope when converted to a directory | Server now rejects directory/wrong-project schedule locations for scoped workflows. Correct project accepted in regression test; client guidance asks for explicit project location. |
| New schedules silently started paused | Optional `enabled` supports creating an enabled schedule atomically with its future `nextRunAt`. Omitted field preserves paused legacy creation and existing enabled state. Regression covers enabled creation, edit, and pause. |

## Unified run and schedule review

Scheduling now uses the same workflow, location, inputs, agents, delivery options, and validation form as Run now. There is no separate Schedules tab. Run activity appears first; the Scheduled list is below its own divider and heading.

Source review confirmed the Schedule a run shortcut initializes Schedule mode before the form mounts. Editing a deleted or unavailable workflow does not silently substitute a different workflow: the form shows an explanation and lets the user choose a replacement. Hidden workflows remain selectable while editing their existing schedules. Root-agent desktop captures for the unified UI are `/workspace/scratch/qa-runs-separated.png`, `/workspace/scratch/qa-unified-setup.png`, and `/workspace/scratch/qa-schedule-shortcut2.png`; this follow-up review inspected source and automated results rather than repeating those desktop actions.

## Limits

- Provider-native MCP loading and a real model’s use of those tools were not verified. The sample tests script that boundary, while exercising actual runner, Git isolation, commands and context propagation.
- Git/CI tests do not prove access to the user’s live GitHub/GitLab instance.
- Source-level non-Git read-only edit checks compare `undefined` trees, so checkout edit detection there relies on provider sandbox behavior. Git-backed planner/reviewer/fetch edit guards are tested.
- Desktop checks covered available Chromium width, not every mobile/native device or theme. No claim that every possible configuration was executed.

## Provider Library and editor follow-up

`npm run check` passed TypeScript, ESLint, and all **55 tests** after adding provider Library discovery (`/workspace/scratch/provider-check.log`). Five independent provider tests cover YAML/TOML definitions, installed Claude plugin scope, native hook metadata, Codex system skills, project inheritance, source deduplication, rereading changed files, malformed sibling survival, file bounds, and invalid paths. They verify unrelated settings are excluded and discovery never executes hooks. A malformed referenced Codex agent initially suppressed valid siblings; per-file error handling fixes this and the regression passes.

The editor no longer has a duplicate Workflow settings shortcut above the canvas or an Edit settings component dropdown. Diagram selection opens the step inspector; one Workflow control returns to general settings. Desktop inspection confirmed the simplified inspector and canvas header. Provider activation and actual use remain native-runtime boundaries; discovery lists configured standard files, not a complete live provider inventory.
