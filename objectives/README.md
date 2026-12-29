# Objectives

Open `objectives/` in your editor to see outstanding work. Each objective is a generated, read-only view;
the daemon restores it from local SQLite state. Use an orchestrator to revise an objective.

```text
objectives/queued/014-invoice-download.md
objectives/active/011-order-retries.md       → repositories/shop/011-order-retries/
objectives/blocked/009-data-retention.md
```

## One background team call

With explicit owner authorization and the workspace plugin enabled, use Code Mode
in the independent root session. For example, with a complete contract in a file:

```js
// @options: {"background": true}
const objective = await Bun.file("invoice-download.md").text()
return await tools.team.delegate({ repository: "shop", objective })
```

Use `search("team.delegate")` for the schema. Pass the exact folder and Markdown
including its heading. Jev concerns return `{concerns: [...]}`; improve the text
or explicitly set `force: true` for a quality exception. Screening errors still fail.
Keep the script in the background so the orchestrator can receive the unique team
notice. The plugin checks for its text and metadata in that session's model input
before dispatch. A notice names the workflow ID, two OpenCode session IDs and
absolute worktree. A reservation expires after 60 seconds without observation;
discard stale notices and verify with `./bin/wf show ID`. An expired unstarted
attempt permits a fresh call. The daemon archives empty sessions and checks the
worktree before cleanup. Inspect failures with `./bin/wf list`.

Open the two sessions by ID. Clarify via ordinary queued `session.prompt` messages
while the script waits. Label sender and team; these messages carry no owner
authority. The reviewer can read the original reply by worker session and message
ID. Only `wf revise` changes a contract, with explicit authorization and screening.
For a genuine block, use `wf show` and resolve the outstanding question before
recovery. Permission and inactivity notices ask you to inspect both sessions;
check pending questions before nudging anyone.

The worker and reviewer record matching reports separately. The daemon checks
their round, base, exact commit (which binds its message) or unchanged primary,
then handles local integration. Success is just `{commit: sha}` or `{unchanged: sha}`.
Idle sessions, approval chat and a pending hold cannot finish the call.
CLI-only work keeps its original reporting and inbox protocol.

### Recover a lost team call

* Check `./bin/wf list` and `./bin/wf show ID` for the waiter, both sessions,
  any hold and the latest revision. Daemon upgrades preserve a live waiter.
  OpenCode and the daemon need the same Linux PID namespace and access to
  `/proc/<pid>/fd`. The call holds a unique unlinked descriptor, closed on
  cancellation or process exit. Until durable landing intent, losing it
  prevents integration. After intent, check the actual outcome before acting.
* After deliberate cancellation, a stop or uncertain loss, obtain **fresh owner
  direction**. In an eligible root run `./bin/wf recover 14 --direction 'Owner
  confirmed continuation of #14 after cancellation'` as a background shell with
  no timeout. For a **known unexpected** loss only, `./bin/wf recover 14
  --unexpected` attests that existing authority still applies. These attestations
  rely on the same local operator trust as delegation. Recovery waits for and
  prints the result; it can also retrieve a recorded result after a lost reply.
  Only one waiter may be active. Tell the worker where to send new questions
  if the orchestrator changed.
* An authorized revision supersedes the old wait. After `wf revise`, use
  `wf recover ID --direction '...'` with the owner's revision instruction.
  Withdraw an unstarted reservation before replacing it. `wf withdraw` stops
  the assignment; inspect retained work before cleanup.
* Retrying the identical invocation preserves identity. A fresh call matching
  a reserved project and exact text reports the prior ID and state or outcome.
  Never use matching text to restart stopped work. A genuinely new repeat needs
  owner authorization and a distinct contract explaining why.

## CLI delegation



Start OpenCode in the workspace root. Any independent, unarchived root session
outside an engineering assignment can orchestrate work. Terminals and subagents
can inspect work with `list`, `status` and `show ID` without following it.

`OPENCODE_SESSION_ID` identifies the caller. Mutations take their session identity from the OpenCode environment.
The workspace and socket are private to the local user. IDs identify cooperative agents; this is not
authentication against other code running as that user. Forks follow independently.

Discuss the outcome before authorizing work. Prepare a Markdown contract outside `objectives/`
describing the desired condition, why it matters, scope, constraints, owner decisions and observable
criteria. Use the first heading as the title. Check related work. Once explicitly authorized:

```sh
./bin/wf delegate shop < /path/to/contract.md
```

Supply the exact folder name in `repositories/<folder>/main` even for one project.
Paths, aliases, symlinks and linked worktrees are rejected. The target stays fixed.
Both peers share a sibling worktree. The directory name `main` is independent of
the branch name; the daemon pins each repository's branch on first use.

`delegate` and `revise` automatically send the exact
contract to Jev via OpenCode. A quality rejection leaves work unchanged and lists only
the concerns, including uncertain findings. For example, if the only concern is a possible
conflict, the message is “Requirements may conflict.” Successful submissions include no
evaluation commentary.

Jev screens the text. Use engineering judgment to check practical consequences and
domain-specific loopholes.

Try without `--force` first and address concerns where possible. Use your judgment to resubmit
individual exceptions with `--force` without asking permission each time.
Only quality findings can be overridden. An unavailable or invalid evaluation still blocks submission.
If false positives recur, present evidence to the owner and obtain explicit approval before
changing Jev’s configuration or commissioning a change.

Every successful CLI delegation creates fresh work, follows it and returns after admission.
Inspect after a lost reply before delegating again. Pass `--after 5,7` to wait for earlier
objectives in any repository of this workspace. Use `./bin/wf show 11 --follow`
to inspect and follow existing work, including any current question. Repeating it
refreshes details. A closed objective cannot be followed. Multiple sessions can
follow independently. Following grants no authority.

Run `./bin/wf receive` as a [background shell tool](../config/README.md#session-inbox).
One call covers all followed work, including later delegations. It returns unread
questions and completion summaries together. Receiving never acknowledges accounts.

The worker and reviewer talk directly. Each chooses and runs checks under the project's
engineering standards. Approval covers the exact commit and its message. The worker reports
their conclusion using the assignment instructions. The daemon trusts that report of independent approval. Inspect the
reviewer's session if uncertain. No-change fulfilment is checked against the current primary revision.
Approved changes land locally, one fast-forward at a time per repository. A blocked landing
leaves other repositories free to integrate. If the primary advances, the same pair
reassesses the change at the new tip.

After the daemon verifies integration and closes the objective, it removes that assignment's
worktree and local branch. **All files left there are disposable**, including ignored output,
untracked files and staged or unstaged edits. Save anything you need before reporting approval.
No-change cleanup still preserves unexpected changes and ignored files other than unchanged
templates. Withdrawal retains the checkout. Manual merges do not schedule cleanup.

See `./bin/wf list` for cleanup failures. Inspect the reported problem (for example, a locked
worktree or an advanced branch) before using `./bin/wf retry-cleanup NAME --request ID`.
Retry applies the same discard policy to previously confirmed integrations without reopening
the objective or repeating the merge.

## When a question needs attention

Use `./bin/wf list` to find blockers and `./bin/wf show ID` to check the current
question and reference. Any eligible root can answer directly, even without
following. Resolve issues within existing authority and consult the owner on
consequential choices. Amendments require owner authorization and evaluation.

```sh
./bin/wf respond int_CURRENT 'Retain the agreed fields because the owner confirmed scope'
./bin/wf respond int_OTHER < /path/to/answer.md
```

The first answer to that reference wins. Never automatically resubmit an answer
under a new reference. Responding resumes work under the current contract.
Answers to engineer questions go to both existing sessions. Clarification outside
the workflow cannot resume blocked work.

Only revise or withdraw with explicit owner authorization. Both require the observed
revision and, if blocked, its current reference. Check the response before assuming
a pending integration stopped. See `./bin/wf help` for flags. Reuse request IDs only
for identical retries of commands requiring one.

Review pending accounts in `./bin/wf list`. After presenting one in a visible reply, verify that reply on
the next owner turn or obtain explicit acknowledgement, then `./bin/wf ack ID --shown TEXT --request ID`.
The live objective disappears on closure. Git carries the durable rationale for changes. No completed
objective archive or Telegram integration.

Releases are manual. Record failures with `./bin/wf hold --reason TEXT --request ID`. The daemon cannot
observe manual failures. Place a hold **before** release to pause integration across the workspace. After verifying the
fix or revert, run `./bin/wf clear-hold REFERENCE --evidence TEXT --request ID`.
