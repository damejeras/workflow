# Workspace configuration

## Upgrade

### Moving to native agent definitions

Finish active teams on the original version before switching. Earlier
teams used `build` and embedded worker instructions in the assignment.
The new version verifies the assigned agent ID and a different receipt.
Keep old histories for reference; retries and follow-ups for those teams
require their original version. Follow the backup steps below.

Check for local files at `AGENTS.md` and `.opencode/agents/{orchestrator,worker,reviewer}.md`
before updating. Reconcile local guidance and check for overrides of these
agent IDs in project or global configuration. Agent-specific overrides
for `build` no longer apply to these roles. OpenCode uses the Markdown body
as the role's system prompt. Check the selected agent in existing root
sessions: an explicit selection takes precedence over the new default.
Select `orchestrator` before commissioning or retrying a team.

### Changing review protocols

Before upgrading **or rolling back**, pause new work, drain every active
team and background call on its original version, resolve permissions and
forms, and close workspace clients. Back up sessions, ignored identity
records, projects, settings and matching source together. Never run both
versions together. Structured review uses new assignment text and retained
tool calls; finish earlier nested reviews on their original version.
Existing peer teams have no native parents; there is no
in-place migration. Keep their history and worktrees. If work remains, stay
on or restore the matching version and finish there. Deleting a parent
recursively deletes descendants. See [recovery](../objectives/README.md#recovery).

### From bin/setup

**Before updating**, pause delegations and Git checkout operations, finish
active work, close workspace clients and back up the old revision, sessions,
ignored files, templates, projects (including Git configs and worktrees) and
local settings. Check for local files at `.opencode/plugins/workflow/` and
`bunfig.toml`; reconcile any conflicts by hand. Keep backups outside discovery
paths. The new version removes the hook executable and auto-loads the plugin.
A remaining local `hook.workflow-templates.*` setting blocks creation of new
teams; manual Git operations can still fail if the executable is missing.

1. Inspect both root `opencode.json` and `opencode.jsonc`. Remove only the
   old `"./src/opencode"` plugin entry (also check for `"./workflow/opencode"`
   or a plugin object with that package). Preserve comments, other plugins
   and settings. Resolve custom options or duplicate registrations with
   their owner before proceeding. Keep valid JSON/JSONC.
2. In Bash at the old workspace root, inspect **every** previously configured
   project, including moved projects. For example:

   ```bash
   main=repositories/shop/main
   expected=$(git rev-parse --sq-quote "$(pwd -P)/src/hooks/post-checkout")
   printf 'Expected command: <%s>\n' "$expected"
   git -C "$main" config --show-origin --get-regexp '^hook\.workflow-templates\.'
   ```

   No entries means nothing to remove. Proceed with these commands only for
   exactly one local command matching the printed value (including the leading
   space) and one local event `post-checkout`, with no other settings:

   ```bash
   git -C "$main" config --local --fixed-value --unset hook.workflow-templates.command "$expected" &&
     git -C "$main" config --local --fixed-value --unset hook.workflow-templates.event post-checkout
   ```

   Repeat the inspection and check `git -C "$main" hook list post-checkout`.
   Confirm the old registration is gone. Stop on errors, mismatches, custom
   hooks or ambiguous origins; reconcile with the owner before updating.
   Preserve unrelated hooks, `core.hooksPath` and Git settings.
3. Update at the same path, run `bun test`, then open a fresh independent
   workspace session and verify a single `tools.team.delegate` in Code Mode.
   If rolling back, close clients and restore matching source and backed-up
   settings together before resuming Git operations.

### From the older bin/wf service

There is no live migration. Do these steps **before replacing the old code**.

1. Pause new submissions. With the old checkout and its usual environment,
   run `./bin/wf status` and `./bin/wf list`. Record the private state path
   from the log location. Inspect open work with `./bin/wf show ID`. Finish
   open assignments, resolve holds, review pending accounts and let pending
   cleanup and hooks finish on that version. Withdraw work only with owner
   authorization. Check for outstanding background calls. If anything is
   unresolved, stay on the old version.
2. Check the list again. Run `./bin/wf stop`, then `./bin/wf status` and
   confirm it says stopped. Close workspace clients and avoid new prompts
   while updating. Preserve the stopped state directory (including SQLite
   and sidecars), old source revision, objectives, templates, local config,
   ignored projects and linked checkouts in your backup. Preserve OpenCode
   sessions. Never delete or reset legacy state to enable the upgrade.
3. Follow the plugin and hook inspection and update steps above. The new
   implementation ignores legacy records,
   snapshots, intervals and integration hooks. Keep them for reference.
   To finish outstanding legacy work discovered later, pause new work,
   restore the matching old source and state and resume there. Never run
   both versions concurrently.

## Settings

OpenCode discovers the tracked plugin automatically. At the workspace
root the plugin sets `orchestrator` as the default agent. A nested project
keeps its own default. The `worker` and `reviewer` definitions use
`hidden: true` to keep them out of the general subagent picker. The plugin
creates these sessions with the required team identity and permissions.
See [AGENTS.md](../AGENTS.md) for the shared rules and role files.
Local `config/skills` is optional.

Override [defaults](../src/config.json) in ignored `config/workflow.json`:
`worker` and `reviewer` are `provider/model` IDs optionally followed by
`#variant`. Use different families (GPT, Claude or Gemini); verify availability
in primary and linked checkouts. `evaluator` selects a decision model.
`jevThreshold` defaults to 0.70, inclusive for each required predicate and
for the probability of absence of each defect. See the [questions](../src/objectives/questions.json).

## Trust

Use a cooperative workspace. Only `orchestrator` can delegate. The plugin
checks the agent recorded on the assistant message that called the tool,
so switching agents later cannot authorize a queued call. It checks the
retained turn and inbox, rejects automation and synthetic or mixed inputs,
and sends worker updates as queued synthetic data. Only a direct owner
instruction authorizes commissioning. **Ordinary `session.prompt` can look
like user input**, especially through the CLI. Metadata is not authentication.
Do not give untrusted clients access to this service, let agents impersonate
the owner or use ordinary prompts to inject workflow notifications. Keep
session metadata, history and project hooks intact. OpenCode and Git access
already allow actions outside this plugin.

## Tests

Run `bun test` from the root for isolated Git, template, upgrade, screening,
retry, interruption and delivery tests. The Bun tests use doubles for OpenCode, including paginated
history, cold catalogs, races and error paths.

Run `./src/tests/team` and `DELAY=1 ./src/tests/team` from the repository root for a disposable OpenCode
2.6.7 loopback. It requires `jq`, `ip`, `unshare`, `mount`, `/mnt` and enabled
user, PID, mount and network namespaces. The probe creates its own home,
service and projects, uses a local scripted provider with two model IDs and
stubs Jev responses. It checks discovery before adding a project, native role isolation, edits to
agent guidance, the nested project default, Code Mode
calls, two structured rounds, delayed oversight, denied reviewer edits,
manual compaction, repeated idle reminders, escalation and new instructions,
permissions and forms on both children, message counts, notification authority,
retry, restart with the old plugin entry, refs, template edits and unchanged Git
configuration. It doesn't test credentials, real model judgment or live
upgrades. Both commands keep fixtures inside this checkout.
