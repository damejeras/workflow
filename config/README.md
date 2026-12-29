# Workspace configuration

## Upgrade

**Existing `repositories/<folder>/main` layout:** keep your checkout and state.
Use `./bin/wf status` after installing the update to activate the new CLI.
Open assignments, sessions, blocked questions, receipts and pending accounts survive.
The team tables and any missing inbox are added transactionally on first startup. Each follower gets the current
question, even if the old plugin showed a notice. Uninjected completions use the
pending account where available; the previous format retained no summary after
account acknowledgment. Legacy event rows remain intact. Older runtimes cannot
open the extended schema; back up while stopped before upgrading.

**Older `worktrees/main` layout only:** use a fresh workspace and private state.

1. Let all old work finish. Check `./bin/wf list`, resolve cleanup failures,
   account for retained worktrees and pending reports, and settle any release
   hold. Stop the old workspace with its own `./bin/wf stop` and wait for
   confirmation. Keep its checkout, local files and private state backed up.
2. Clone the new workflow into a **new physical directory**. The private state
   key is the first 20 hex characters of SHA-256 of `pwd -P` without the newline.
   Before running `bin/wf` or opening OpenCode, verify this location is unused:
   ```sh
   key=$(printf %s "$(pwd -P)" | sha256sum)
   state=${XDG_STATE_HOME:-$HOME/.local/state}/workflow/${key:0:20}
   test ! -e "$state" && test ! -L "$state"
   ```
   If it exists, choose another fresh workspace path. Even a new clone at an old
   path can launch the cached `current/src/cli.ts` and pinned daemon. Do not copy
   the old state or runtime. IDs, subscriptions and holds start fresh.
3. Clone each project into `repositories/<folder>/main`. Include local-only
   commits and check the intended branch before first use. Review local settings,
   hooks, skills and automation for project-specific paths. Put each project's
   selected templates in `templates/<folder>/`. Keep project instructions out
   of shared parent directories and shared OpenCode settings.
4. Run `./bin/setup`, then `./bin/wf status --json`. Confirm the running and available
   digests agree and `./bin/wf list` is empty. Start fresh sessions in
   the new workspace root.

## Settings

`config/workflow.json` is optional. Its settings override the [defaults](../src/config.json).
The daemon ignores any legacy `check` entry. The worker and independent reviewer each
choose and run checks under the project’s engineering standards. Keep test instructions
in the project where both can find them.

Keep local skills in `config/skills/<name>/SKILL.md`. To load them from the
workspace root, add `"skills": ["./config/skills"]` to your local OpenCode
configuration. Relative skill paths resolve from the active directory.
Review inherited settings in project sessions. Use `templates/<folder>/` for copies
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
Keep the same workspace path, operating system user, OpenCode service, `XDG_STATE_HOME` and project paths.
State lives under `${XDG_STATE_HOME:-$HOME/.local/state}/workflow/<workspace-hash>/`. Do not replace
a primary repository or delete the state directory while assignments exist. Never run `git clean`
in the outer workspace: ignored files include all projects. Each primary branch is pinned on
first use. Listing can wake a coordinator with outstanding work.

## Automatic workspace updates

Daemon commands (including start, status and worker reports) check the workspace's
Git HEAD before sending the request. A clean, valid update normally takes over
and serves that same command. Help and stop skip discovery.
Idle coordination and crash recovery alone never look for updates.
Install trusted changes locally as usual. The daemon never fetches or pulls them.
Text status omits the available digest when it matches the running version.
`./bin/wf status --json` shows `update.running` and `update.available`: digests of the files and modes
in `bin/wf` and `src/` (except `*.test.ts` and `tests/`).
Project commits, guides, templates, local settings and `config/hooks.ts` are outside that version.
Start with a clean runtime on first use. A workspace without a root Git repository
runs local files without automatic updates. A launcher predating this feature
needs one manual stop and start to enable it.

Staged, unstaged or untracked runtime changes defer adoption (`pending: dirty`).
When clean, the service checks the candidate launcher, daemon, CLI, configuration
and storage against a private SQLite copy. During `draining`, status stays available;
pending receives are interrupted before other jobs drain. For commands with request IDs, retry with identical input and the original ID. Accepted requests,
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
3. Check `./bin/wf status --json` for matching running and available digests and inspect
   `./bin/wf list`. If the pinned CLI itself fails, use the corrected checkout's
   `bun src/cli.ts stop` and `bun src/cli.ts start` from the workspace root.

If the installed shell script itself is broken, run `bun STATE/current/src/cli.ts status`
with STATE replaced by the workspace state directory, and restore the script.
Startup requires an empty database or the exact [workflow](../src/storage/schema.sql)
and [event](../src/storage/events.sql) schema at SQLite user version 0, with or without
the [session inbox](../src/storage/inbox.sql).
On a storage refusal keep the database and WAL together, stop coordination, back up
the state directory and restore compatible code. Never reset a version marker to force startup.

## OpenCode

Setup creates an ignored root `opencode.json` with `"plugins": ["./src/opencode"]`
if missing. Setup leaves an existing file untouched and rejects the old plugin
path. Add the plugin to enable background teams and guidance, or omit
it to use the CLI alone. With the plugin, independent root sessions receive
[orchestration guidance](../src/opencode/orchestrator.md) on their first
prompt, even offline. Project sessions use their own instructions.
See [background delegation and recovery](../objectives/README.md#one-background-team-call).
The team tool contacts the local daemon and observes the invoking session's
notice in the context hook. No background settings are changed.
Run `./src/tests/team` with the same prerequisites as the context probe below
to exercise Code Mode, a loopback provider, fake model catalog and Jev responses,
direct clarification, daemon handover, parallel waits and restart recovery.

### Session inbox

Use `./bin/wf receive` in a background OpenCode shell call without a timeout.
One pending call per session is allowed. It waits while any followed objective
is open, including after a question has been read. New delegations during the
wait count too. Withdrawal closes work without sending a completion; when
nothing remains the result is empty. A new question replaces any obsolete one.
Completion summaries survive closure, account acknowledgment and restart.

Each call ends after one batch. OpenCode can resume an idle session when the
tool finishes. No automation, daemon prompt or plugin is needed. There is no
delivery acknowledgment or redelivery after the daemon returns a result.
Use `./bin/wf list` and `show ID` to check facts after a lost reply. Updates grant
no authority and never acknowledge owner accounts.

Run `WF_LONG_WAIT=1 ./bin/test` to include an 85-second idle CLI wait. The
default uses a shorter wait. For an optional isolated OpenCode 2.6.7 check,
run `./src/tests/context` with `jq`, `ip`, an available `/mnt` mount point and user
namespaces enabled. A private home, network and local provider exercise a
background shell tool, verify the session goes idle and check the next model
request for the completed result. The probe also checks root-only guidance
and assignment-local instructions.

## After local integration

To opt in, create a regular `config/hooks.ts` file in the workspace root.
It is Git-ignored. A symlink is rejected. Files in project checkouts cannot enable the hook. This example prints the change to the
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
