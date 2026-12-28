# Workspace configuration

## Upgrade

From the layout with `wf`, `workflow/` and `.workflow/setup`:

1. Finish active assignments first: existing conversations can contain old report
   commands. Run `./wf stop` **before** updating and wait for confirmation. Back
   up the private state directory and local files. Keep the workspace path,
   project, user, OpenCode service and `XDG_STATE_HOME` unchanged.
2. Before checkout, inspect ignored as well as tracked files. Move any existing
   local files colliding with `bin/`, `src/` or the new guides aside,
   especially `templates/README.md`. Git can overwrite ignored files.
   Save local source edits separately. Update the workflow repository in place.
3. Copy `.workflow/local.json` to `config/workflow.json`, root `hooks.ts` to
   `config/hooks.ts` and `.workflow/skills/` contents to `config/skills/` where
   present. Compare and merge manually if destinations already exist. Change
   hook imports from `./workflow/hooks` to `../src/hooks`, review other relative
   paths, and update any old automation. Leave project
   files, existing worktrees and other `templates/` files in place.
4. In root `opencode.json`, replace `./workflow/opencode` with `./src/opencode`
   in `plugins`. Preserve other entries and settings. Check for other old
   registrations and start fresh sessions.
5. Run `./bin/setup` to replace the named Git hook, then `./bin/wf start` and
   `./bin/wf status`. Confirm the running and available digests agree and
   inspect `./bin/wf list`. The new launcher skips the old cached layout and
   pins the new runtime on startup. Keep the database, WAL and runtime copies.
   Retire old local files only after checking the new copies.

## Settings

`config/workflow.json` is optional. Its settings override the [defaults](../src/config.json).
The daemon ignores any legacy `check` entry. The worker and independent reviewer each
choose and run checks under the project’s engineering standards. Keep test instructions
in the project where both can find them.

Keep local skills in `config/skills/<name>/SKILL.md`. To load them from the
workspace root, add `"skills": ["./config/skills"]` to your local OpenCode
configuration. Relative skill paths resolve from the active directory.
Review inherited settings in project sessions. Use `templates/` for copies
that should travel to new worktrees.

Check that Git configuration is safe for local automation. No push, tags, remote
deployment, or automatic release. Integration requires a clean checkout and independent
approval of the exact commit and its message.
No replay exception. Any rebase requires renewed review. Use a project with an appropriate Git identity.

## Running the daemon

`./bin/wf status`, `./bin/wf list` and other daemon commands start coordination on demand.
Help stays offline. A detached launcher keeps the daemon running when the terminal closes
and restarts it after a crash, backing off from 250 ms to 8 seconds for repeated failures.
After a reboot or loss of the launcher, make another contact. There is no boot service.
`./bin/wf status` shows the daemon PID and log path. Automatic startup output goes to
`daemon.log` in the private state directory below. Check this file for repeated failures;
it is append-only, so move it aside while stopped if needed.

Use `./bin/wf stop` to pause this workspace until `./bin/wf start`, including across restarts.
These local controls need no session or request ID. Stop records the pause even when offline,
then waits for in-flight work, including integration hooks, to drain.
If stop confirmation times out, the pause remains;
retry stop to confirm completion. Independent OpenCode sessions continue. Retry any interrupted
worker report after start with its original request ID. Restart after changing local settings.
For foreground operation in an enabled, idle workspace, `./bin/wf daemon` still runs until Ctrl-C;
another contact can start coordination again. Use stop for a persistent pause.
Keep the same workspace path, operating system user, OpenCode service, `XDG_STATE_HOME` and project.
State lives under `${XDG_STATE_HOME:-$HOME/.local/state}/workflow/<workspace-hash>/`. Do not replace
the primary repository or delete the state directory while assignments exist. Never run `git clean`
in the outer workspace: ignored files include the entire project. The primary branch is pinned on
first use. Listing can wake a coordinator with outstanding work.

## Automatic workspace updates

Daemon commands (including start, status and worker reports) check the workspace's
Git HEAD before sending the request. A clean, valid update normally takes over
and serves that same command. OpenCode context calls in initialized workspaces
also trigger discovery without waiting for adoption. Help and stop skip discovery.
Idle coordination and crash recovery alone never look for updates.
Install trusted changes locally as usual. The daemon never fetches or pulls them.
`./bin/wf status` shows `update.running` and `update.available`: digests of the files and modes
in `bin/wf` and `src/` (except `*.test.ts` and `tests/`).
Project commits, guides, templates, local settings and `config/hooks.ts` are outside that version.
Start with a clean runtime on first use. A workspace without a root Git repository
runs local files without automatic updates. A launcher predating this feature
needs one manual stop and start to enable it.

Staged, unstaged or untracked runtime changes defer adoption (`pending: dirty`).
When clean, the service checks the candidate launcher, daemon, CLI, configuration
and storage against a private SQLite copy. During `draining`, status stays available;
if a long drain prevents delivery, retry with identical input and the original request ID. Accepted requests,
merges and hooks finish before the launcher rechecks the checkout and replaces itself.
The new daemon resumes from the same records and sessions. Stop takes precedence.
At takeover the launcher switches the state directory's `current` link before launching
the validated runtime. The CLI and crash retries follow that link even if startup fails.
Keep the runtime copies and `retired-*` markers private and intact. Each distinct
version consumes additional disk space. A replaced digest cannot be activated again;
install a new corrected version even if you are undoing a change.

A validation failure leaves the existing coordinator running. See `update.failed`
and the daemon log. Fix or revert the committed change; a rejected version isn't
continually retried. After correcting a local prerequisite, stop and start to retry.

After takeover there is no automatic rollback. If the daemon cannot stay up:

1. Check `daemon.log` for the failing digest and exit reason (foreground: check stderr).
   Run `./bin/wf stop` and wait for confirmation. Back up the state directory.
2. Install a clean, committed correction in the same workspace. Run `./bin/wf start`.
   While stopped, start validates a changed clean runtime on a private database copy
   before switching versions. Rejection leaves coordination stopped. Dirty edits
   are ignored and start retries the pinned version.
3. Check `./bin/wf status` for matching running and available digests and inspect
   `./bin/wf list`. If the pinned CLI itself fails, use the corrected checkout's
   `bun src/cli.ts stop` and `bun src/cli.ts start` from the workspace root.

If the installed shell script itself is broken, run `bun STATE/current/src/cli.ts status`
with STATE replaced by the workspace state directory, and restore the script.
Only SQLite user version 0 is supported. Startup recognizes the exact
[pre-event schema](../src/storage/schema.sql) and adds the
[event table and indexes](../src/storage/events.sql) transactionally.
Existing data stays in place. There is no backfill. Back up state before
upgrading: older runtimes refuse the expanded database.
On a storage refusal keep the database and WAL together, stop coordination, back up
the state directory and restore compatible code. Never reset a version marker to force startup.

## OpenCode

Setup creates an ignored root `opencode.json` with `"plugins": ["./src/opencode"]`
if missing. Setup leaves an existing file untouched and rejects the old plugin
path. Add the plugin to enable orchestration guidance and live status, or omit
it to use the CLI alone. With the plugin, independent root sessions receive
[orchestration guidance](../src/opencode/orchestrator.md) on their first
prompt, even offline or unattached. Project sessions use their own instructions.
Only attached roots can receive live workflow status. In an initialized workspace
the hook may start the daemon without waiting for readiness, so status may
be absent on the first call. Opening an editor window alone has no effect.

### Subscription wakes

Creation automatically subscribes the attached root. Other attached roots
can use `./bin/wf subscribe 11 --request follow-11`. No monitor or extra
setting is needed. The daemon records recipients when a new question blocks
work, a change integrates locally, or verification confirms satisfaction
without changes. Taking or releasing a question, ordinary progress, retries
and withdrawal don't send notifications. New subscribers get future events.
The event survives closure, account acknowledgment and daemon restart.

On a poll, the daemon rechecks the root and waits for no running turn, inbox
items, forms or permissions. It arms event IDs, objective numbers and types
before sending an empty, resuming OpenCode prompt. Queue delivery protects
a turn that starts during the check. The terminal shows the assistant reply;
OpenCode retains an empty user item internally. The plugin gets the batch
through `wf context`. Verify current facts with `./bin/wf list` and `show`:
a question may already be resolved. These are status updates only. They
grant no authority and never acknowledge owner accounts.

A failed send retries on a later poll with the same message ID, including
after restart. This relies on OpenCode retaining its deduplication records.
Admission ends automatic prompting even if the lookup or model fails. Until
the hook confirms injection, armed events can appear on a subsequent turn;
a lost confirmation can repeat context. An unavailable or ineligible session
can stay pending indefinitely. Check `./bin/wf status`, the daemon log and
`./bin/wf list` if a reply is missing. Keep the root plugin enabled and
current: omitting it leaves empty wakes without workflow guidance. A wake
cannot guarantee a visible reply. Event records contain no report or
question text; they take additional space as subscriptions receive events.

Optional manual check: run `./src/tests/context` from the root with OpenCode
2.6.7, `tmux`, `jq`, `ip`, an available `/mnt` mount point and user namespaces enabled.
It uses a private home, workspace and network with a local provider that never
calls tools. It prints each fresh session's raw context index and the first model
request's `[orchestration, local engineering]` flags. The live raw index shows
discovered instruction files but omits context-hook additions in this version;
the provider request confirms those additions. Expect `[true,false]` at root
and `[false,true]` with only the assignment's `AGENTS.md` in the worktree.
The probe attaches a disposable root, blocks a fixture objective, checks
the second model request for the new event and compares terminal user
blocks before and after the wake. It replays the ticket and checks for
an idle session with no extra model request.

## After local integration

To opt in, create a regular `config/hooks.ts` file in the workspace root.
It is Git-ignored. A symlink is rejected. Files in `worktrees/main` or other
project checkouts cannot enable the hook. This example prints the change to the
terminal for `./bin/wf daemon` or to `daemon.log` for automatic startup. Use
`./bin/wf status` to find the log:

```ts
import { defineHooks } from "../src/hooks"

export default defineHooks({
  async integrated(event) {
    const { id, title, summary } = event.objective
    console.log(`#${id} ${title}\n${summary}`)
    console.log(event.primary, event.previous, "→", event.commit)
  },
})
```

`defineHooks` infers the numeric objective ID and string fields. `summary` is
the worker's owner-facing account. `primary` is the absolute checkout path.
Use the full assessed base (`previous`) and integrated commit (`commit`) for
Git operations: another integration may advance the checkout during the hook.
Treat titles and summaries as data, never shell commands.

After verifying the exact tip and recording closure, the daemon checks for
the file and starts a separate Bun process in the workspace root. The runner
reads the snapshot as JSON on stdin and awaits the callback. Only install
trusted code: it runs with your permissions. This grants no release authority
and does not gate later integrations. Hooks can overlap.

A failed launch, invalid module, rejected callback, nonzero exit or five-minute
runner timeout produces `ERROR: integrated hook failed` with objective ID and
commit on daemon stderr (`daemon.log` for automatic startup). Runner stderr
is suppressed; keep secrets out of stdout. Failure leaves integration intact. There are no retries or rollback.
Normal shutdown drains running hooks. Recovery of a landing interrupted before
closure invokes the hook when closure succeeds. After closure, restart never
replays it: a crash can lose delivery or leave external effects uncertain.
Check those effects before repeating them manually.

No hook runs for a no-change result, withdrawal, held or failed attempt,
manual Git operation, or cleanup. Remove `config/hooks.ts` to disable future calls.

## Where to change things

- [Peer instructions](../src/agents/) are read when preparing new messages. Change them without rebuilding.
- [Evaluation questions](../src/objectives/questions.json) are read on evaluation.
- [Lifecycle](../src/objectives/), [interventions](../src/interventions/), [worker reporting](../src/assignments/).
- [Daemon decisions](../src/daemon/reconcile.ts), [local Git safety](../src/delivery/git.ts).
- [SQLite schema](../src/storage/schema.sql), [Markdown view](../src/view/render.ts).
- [OpenCode session bridge and optional plugin](../src/opencode/), [CLI](../src/cli.ts).

Before relying on unattended integration, exercise a disposable objective with the actual providers,
permissions, project tests and hooks. Verify peers can exchange messages across the worktree, survive
a restart, and receive only their own instructions. Test a blocked question, recovery after interruption,
a failing project test and competing changes. Keep real projects out of the trial until these checks pass.
