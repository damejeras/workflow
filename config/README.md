# Workspace configuration

## Upgrade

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
3. Install the committed update at the same workspace path. Run `./bin/test`
   and `./bin/setup`. Reopen the workspace and check the plugin in a fresh
   independent session. The new implementation ignores legacy records,
   snapshots, intervals and integration hooks. Keep them for reference.
   To finish outstanding legacy work discovered later, pause new work,
   restore the matching old source and state and resume there. Never run
   both versions concurrently.

## Settings

Setup adds `./src/opencode` to root `opencode.jsonc` or `opencode.json`,
creating the latter if neither exists. Keep one active entry and preserve
unrelated configuration. Replace a legacy `./workflow/opencode` entry by
hand first. Setup registers only the named `workflow-templates` post-checkout
hook in project Git configuration. Keep optional skills in `config/skills`.

Override [defaults](../src/config.json) in ignored `config/workflow.json`:
`worker` and `reviewer` are `provider/model` IDs optionally followed by
`#variant`. Use different families (GPT, Claude or Gemini); verify availability
in primary and linked checkouts. `evaluator` selects a decision model.
`jevThreshold` defaults to 0.70, inclusive for each required predicate and
for the probability of absence of each defect. See the [questions](../src/objectives/questions.json).

## Trust

Use a cooperative workspace. The plugin checks the invoking assistant's
retained turn and inbox, rejects automation and synthetic or mixed inputs,
and sends worker updates as queued synthetic data. Only a direct owner
instruction authorizes commissioning. **Ordinary `session.prompt` can look
like user input**, especially through the CLI. Metadata is not authentication.
Do not give untrusted clients access to this service, let agents impersonate
the owner or use ordinary prompts to inject workflow notifications. Keep
session metadata, history and project hooks intact. OpenCode and Git access
already allow actions outside this plugin.

## Tests

Run `./bin/test` for isolated Git, setup, screening, retry, interruption and
delivery tests. The Bun tests use doubles for OpenCode, including paginated
history, cold catalogs, races and error paths.

Run `./src/tests/team` from the repository root for a disposable OpenCode
2.6.7 loopback. It requires `jq`, `ip`, `unshare`, `mount`, `/mnt` and enabled
user, PID, mount and network namespaces. The probe creates its own home,
service and projects, uses a local scripted provider with two model IDs and
stubs Jev responses. It checks Code Mode calls, prompts, peer discussion,
ordered replies, notification authority, retry, service restart, refs and
files. It doesn't test provider credentials, real model judgment or live
upgrades. Both commands keep fixtures inside this checkout.
