# Objective workflow

Clone this repository as your workspace. Your project has its own Git history in `worktrees/main/`.
Open `objectives/` in your editor to see outstanding work. Each file is a generated, read-only view;
the daemon restores it from local SQLite state. Use an orchestrator to revise an objective.

```text
objectives/queued/014-invoice-download.md
objectives/active/011-order-retries.md       → worktrees/011-order-retries/
objectives/blocked/009-data-retention.md
```

## Try it locally

Linux, Bun 1.4, Git 2.54+ with named hooks, `flock`, and OpenCode V2 (tested against 2.6.7).
No build or dependency install. The daemon uses the same local OpenCode service as the CLI.
Use a disposable project first. This tool runs agents and project code as your user.

```sh
./.workflow/test
git clone <project-url> worktrees/main   # ordinary checkout with an initial commit
./.workflow/setup
./wf help
```

Choose the project's required verification command. For example, for a Bun project:

```sh
printf '%s\n' '{"check":["bun","test"]}' > .workflow/local.json
./wf status
```

`./wf status`, `./wf list` and other daemon commands start coordination on demand.
Help stays offline. A detached launcher keeps the daemon running when the terminal closes
and restarts it after a crash, backing off from 250 ms to 8 seconds for repeated failures.
After a reboot or loss of the launcher, make another contact. There is no boot service.
`./wf status` shows the daemon PID and log path. Automatic startup and check output go to
`daemon.log` in the private state directory below. Check this file for repeated failures;
it is append-only, so move it aside while stopped if needed.

Use `./wf stop` to pause this workspace until `./wf start`, including across restarts.
These local controls need no session or request ID. Stop records the pause even when offline,
then waits for in-flight work, including checks and integration hooks, to drain.
If stop confirmation times out, the pause remains;
retry stop to confirm completion. Independent OpenCode sessions continue. Retry any interrupted
worker report after start with its original request ID. Restart after changing local settings.
For foreground operation in an enabled, idle workspace, `./wf daemon` still runs until Ctrl-C;
another contact can start coordination again. Use stop for a persistent pause.
Settings in `.workflow/local.json` override [defaults](../workflow/config.json).
`check` is an argument array run in a clean assignment checkout; supply a script if setup is necessary.
Check that the command and Git configuration are safe for local automation. No push, tags, remote
deployment, or automatic release. Integration requires the exact reviewed commit and successful checks.
No replay exception. Any rebase requires renewed review. Use a project with an appropriate Git identity.

Keep the same workspace path, operating system user, OpenCode service, `XDG_STATE_HOME` and project.
State lives under `${XDG_STATE_HOME:-$HOME/.local/state}/workflow/<workspace-hash>/`. Do not replace
the primary repository or delete the state directory while assignments exist. Never run `git clean`
in the outer workspace: ignored files include the entire project. The primary branch is pinned on
first use. Listing can wake a coordinator with outstanding work.

## Project files in new worktrees

Put optional files such as `AGENTS.md` in `templates/` beside `wf`. This directory
is local and ignored by the outer repository. Setup registers a named Git hook
alongside project hooks. On a new linked checkout, including `git worktree add`,
it recursively copies regular files and dotfiles, **replacing even tracked files**.
Symlinks, `.git` entries and file/directory conflicts are skipped. Missing or empty
templates are fine. Setup and upgrades leave your templates and `worktrees/main`
files alone. Switching branches and resuming assignments never refresh copies.

The project controls ignores and staging. Check `git status` before staging.
Both peers start with the copies present. The hook records paths, modes and
digests in the worktree's private Git directory so preparation retries and
no-change cleanup can distinguish unchanged copies from other edits.
Verification still requires a clean assignment: include intended changes
in the reviewed commit, restore unwanted tracked edits and move aside or
remove unwanted new files before reporting. Ignored files follow project rules.

### Migrating an existing workspace

Before updating, save any local edits to root `AGENTS.md` and `.workflow/templates/`
outside those paths. Keep project files already in main and existing worktrees.
Select the files you want for future assignments and copy them into `templates/`
without replacing existing choices. Review old workflow-generated entries in
`worktrees/main/.git/info/exclude` and remove only those you no longer want.
Remove stale orchestration copies or imports (including `CLAUDE.md` references),
old template instruction paths and any parent `worktrees/opencode.json` or
`assignment.md` workaround after preserving unrelated configuration. Rerun
`./.workflow/setup` and register the plugin as below. Start fresh sessions to
avoid instructions retained in old conversations.

Finish existing assignments before updating if practical. Older worktrees lack
copy records, so no-change cleanup preserves leftover template files and may
report an error. Check `./wf list`, inspect the affected worktree and move any
leftover copies you want to keep somewhere safe. Once you have accounted for
all changes and removed unwanted copies, run `./wf retry-cleanup NAME --request ID`.

## Automatic workspace updates

Daemon commands (including start, status and worker reports) check the workspace's
Git HEAD before sending the request. A clean, valid update normally takes over
and serves that same command. OpenCode context calls in initialized workspaces
also trigger discovery without waiting for adoption. Help and stop skip discovery.
Idle coordination and crash recovery alone never look for updates.
Install trusted changes locally as usual. The daemon never fetches or pulls them.
`./wf status` shows `update.running` and `update.available`: digests of the files and modes
in `wf`, `workflow/` (except `*.test.ts`) and `agents/`, including the launcher.
Project commits, templates, local settings and your `hooks.ts` are outside that version.
Start with a clean runtime on first use. A workspace without a root Git repository
runs local files without automatic updates. A launcher predating this feature
needs one manual stop and start to enable it.

Staged, unstaged or untracked runtime changes defer adoption (`pending: dirty`).
When clean, the service checks the candidate launcher, daemon, CLI, configuration
and storage against a private SQLite copy. During `draining`, status stays available;
if a long drain prevents delivery, retry with identical input and the original request ID. Accepted requests, checks,
merges and hooks finish before the launcher rechecks the checkout and replaces itself.
The new daemon resumes from the same records and sessions. Stop takes precedence.
Crash recovery and the CLI use the last started runtime copy in the state directory;
keep these copies private and intact. Each distinct version consumes additional disk space.

A validation failure leaves the existing coordinator running. See `update.failed`
and the daemon log. Fix or revert the committed change; a rejected version isn't
continually retried. After correcting a local prerequisite, stop and start to retry.
A candidate that fails to start or crashes three times in quick succession falls back
to its predecessor. These checks cannot guarantee correct runtime behavior.
If the installed shell script itself is broken, run `bun STATE/current/workflow/cli.ts status`
with STATE replaced by the workspace state directory, and restore the script.
Only SQLite user version 0 with the existing schema is supported. There is no migration.
On a storage refusal keep the database and WAL together, stop coordination, back up
the state directory and restore compatible code. Never reset a version marker to force startup.

## Work with your orchestrator

Start OpenCode in the workspace root. At your explicit request, that session registers once:

```sh
./wf attach --authorized 'Owner requested orchestration here' --request register-1
```

`OPENCODE_SESSION_ID` identifies the caller. Mutations take their session identity from the OpenCode environment; only the context hook accepts `--session`.
The workspace and socket are private to the local user. IDs identify cooperative agents; this is not
authentication against other code running as that user. Forks must register afresh.

Add `"plugins": ["./workflow/opencode"]` to the workspace `opencode.json`,
preserving other plugins. Independent root sessions receive
[orchestration guidance](../workflow/opencode/orchestrator.md) on their first
prompt, even offline or unattached. Project sessions use their own instructions.
Only attached roots can receive live workflow status. In an initialized workspace
the hook may start the daemon without waiting for readiness, so status may
be absent on the first call. Opening an editor window alone has no effect.
The hook cannot wake an idle session. `./wf list` and `./wf show 11` work independently.

Optional manual check: run `./.workflow/test-context` from the root with OpenCode
2.6.7, `jq`, `ip`, an available `/mnt` mount point and user namespaces enabled.
It uses a private home, workspace and network with a local provider that never
calls tools. It prints each fresh session's raw context index and the first model
request's `[orchestration, local engineering]` flags. The live raw index shows
discovered instruction files but omits context-hook additions in this version;
the provider request confirms those additions. Expect `[true,false]` at root
and `[false,true]` with only the assignment's `AGENTS.md` in the worktree.

Discuss the outcome before authorizing work. Prepare a Markdown contract outside `objectives/`
describing the desired condition, why it matters, scope, constraints, owner decisions and observable
criteria. Check related work. Once authorized:

```sh
./wf create --file /path/to/contract.md --title 'Order retries' \
  --authorized 'Owner requested implementation through local integration' --request orders-1
```

From a registered session, `create`, `revise` and `resolve --file` automatically send the exact
contract to Jev via OpenCode. `./wf evaluate --file /path/to/contract.md` is optional inspection;
it grants no approval. Each of the 19 probabilities must meet the provisional minimum
(`jevThreshold`, default 0.70, inclusive). Rejection lists every low score and leaves work unchanged.

Try without `--force` first and address warnings where possible. Use your judgment to resubmit
individual exceptions with `--force` and a fresh request ID without asking permission each time.
Only low scores can be overridden. An unavailable or invalid evaluation still blocks submission.
If repeated false positives suggest the threshold is too aggressive, present evidence to the owner
and obtain explicit approval before changing it in `.workflow/local.json` or commissioning a change.

Reuse a request ID for identical retries. Change it for a new action. Pass `--after 5,7` to wait for
earlier objectives. Creation queues immediately and returns preallocated peer IDs. No draft or second
backlog. To follow another assignment, use `./wf subscribe 11 --request follow-11`.

The worker and reviewer talk directly. The worker reports their conclusion using instructions
provided with the assignment. The daemon trusts that report of independent approval. Inspect the
reviewer's session if uncertain. No-change fulfilment is checked against the current primary revision.
Approved changes land locally, one fast-forward at a time. Drift or failed verification sends the
assignment back to the same pair.

After the daemon verifies integration and closes the objective, it removes that assignment's
worktree and local branch. **All files left there are disposable**, including ignored output,
untracked files and staged or unstaged edits. Save anything you need before reporting approval.
No-change cleanup still preserves unexpected changes and ignored files other than unchanged
templates. Withdrawal retains the checkout. Manual merges do not schedule cleanup.

See `./wf list` for cleanup failures. Inspect the reported problem (for example, a locked
worktree or an advanced branch) before using `./wf retry-cleanup NAME --request ID`.
Retry applies the same discard policy to previously confirmed integrations without reopening
the objective or repeating the merge.

## When a question needs attention

All blocked questions stay discoverable via `./wf list`, including those held by other conversations.
Use `./wf show ID` for the current reference. Acquire before intervening:

```sh
./wf acquire 9 --ref int_CURRENT --request handle-9
# Use the NEW reference from acquire.
./wf resolve 9 --ref int_NEW --decision 'Retain the agreed invoice fields' \
  --basis 'Owner clarified retention scope' --file /path/to/amended.md \
  --authorized 'Owner approved revised terms' --request answer-9
```

Use `--retry` instead of `--file` only for an operational retry without a contract change. A hold
survives inactivity and restarts. `release` gives it up. `takeover` or `resolve --takeover` requires
explicit owner direction or a definitive answer to that question. Never automatically resubmit an
old answer under a new reference. Clarifications do not authorize new implementation while blocked.

`revise` and `withdraw` require the observed revision and, if blocked, its current reference. Check
the response before assuming a pending integration stopped. See `./wf help` for flags.
Review pending accounts in `./wf list`. After presenting one in a visible reply, verify that reply on
the next owner turn or obtain explicit acknowledgement, then `./wf ack ID --shown TEXT --request ID`.
The live objective disappears on closure. Git carries the durable rationale for changes. No completed
objective archive or Telegram integration.

Releases are manual. Record failures with `./wf hold --reason TEXT --request ID`. The daemon cannot
observe manual failures. Place a hold **before** release to guarantee a pause. After verifying the
fix or revert, run `./wf clear-hold REFERENCE --evidence TEXT --request ID`.

## After local integration

To opt in, create a regular `hooks.ts` file beside `wf` in the workspace root.
It is Git-ignored. A symlink is rejected. Files in `worktrees/main` or other
project checkouts cannot enable the hook. This example prints the change to the
terminal for `./wf daemon` or to `daemon.log` for automatic startup. Use
`./wf status` to find the log:

```ts
import { defineHooks } from "./workflow/hooks"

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
manual Git operation, or cleanup. Remove `hooks.ts` to disable future calls.
## Where to change things

- [Peer instructions](../agents/) are read when preparing new messages. Change them without rebuilding.
- [Evaluation questions](../workflow/objectives/questions.json) are read on evaluation.
- [Lifecycle](../workflow/objectives/), [interventions](../workflow/interventions/), [worker reporting](../workflow/assignments/).
- [Daemon decisions](../workflow/daemon/reconcile.ts), [local Git safety](../workflow/delivery/git.ts).
- [SQLite schema](../workflow/storage/schema.sql), [Markdown view](../workflow/view/render.ts).
- [OpenCode session bridge and optional plugin](../workflow/opencode/), [CLI](../workflow/cli.ts).

Before relying on unattended integration, exercise a disposable objective with the actual providers,
permissions, checks and project hooks. Verify peers can exchange messages across the worktree, survive
a restart, and receive only their own instructions. Test a blocked question, recovery after interruption,
a failed check and competing changes. Keep real projects out of the trial until these checks pass.
