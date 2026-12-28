# Objectives

Open `objectives/` in your editor to see outstanding work. Each objective is a generated, read-only view;
the daemon restores it from local SQLite state. Use an orchestrator to revise an objective.

```text
objectives/queued/014-invoice-download.md
objectives/active/011-order-retries.md       → repositories/shop/011-order-retries/
objectives/blocked/009-data-retention.md
```

## Work with your orchestrator

Start OpenCode in the workspace root. At your explicit request, that session registers once:

```sh
./bin/wf attach --authorized 'Owner requested orchestration here' --request register-1
```

`OPENCODE_SESSION_ID` identifies the caller. Mutations take their session identity from the OpenCode environment; only the context hook accepts `--session`.
The workspace and socket are private to the local user. IDs identify cooperative agents; this is not
authentication against other code running as that user. Forks must register afresh.

Discuss the outcome before authorizing work. Prepare a Markdown contract outside `objectives/`
describing the desired condition, why it matters, scope, constraints, owner decisions and observable
criteria. Check related work. Once authorized:

```sh
./bin/wf create --repository "$(pwd -P)/repositories/shop/main" \
  --file /path/to/contract.md --title 'Order retries' \
  --authorized 'Owner requested implementation through local integration' --request orders-1
```

Every objective targets one ordinary primary checkout. Supply its exact canonical
absolute path even for a single project. Relative paths, aliases, symlinks and linked
worktrees are rejected. The target stays fixed through revisions and retries.
Both peers share a sibling worktree. The directory name `main` is independent of
the branch name; the daemon pins each repository's branch on first use.

From a registered session, `create`, `revise` and `resolve --file` automatically send the exact
contract to Jev via OpenCode. `./bin/wf evaluate --file /path/to/contract.md` is optional inspection;
it grants no approval. Each [predicate](../src/objectives/questions.json) reports the probability
that its statement is true. In one response, outcome, purpose and evidence must each reach
`jevThreshold` (default 0.70), and each of the eight defects must score at most one minus
that threshold (default 0.30). Both limits are inclusive. Inspection shows the required
truth value, whether the score passes, and whether it is uncertain (neither answer reaches
the configured confidence). Uncertainty blocks normal submission. Rejection lists every
finding and leaves work unchanged.

Jev screens the text. Use engineering judgment to check practical consequences and
domain-specific loopholes.

Try without `--force` first and address warnings where possible. Use your judgment to resubmit
individual exceptions with `--force` and a fresh request ID without asking permission each time.
Only quality findings can be overridden. An unavailable or invalid evaluation still blocks submission.
If repeated false positives suggest the threshold is too aggressive, present evidence to the owner
and obtain explicit approval before changing it in `config/workflow.json` or commissioning a change.

Reuse a request ID for identical retries. Change it for a new action. Pass `--after 5,7` to wait for
earlier objectives in any repository of this workspace. Creation queues immediately and returns preallocated peer IDs. No draft or second
backlog. To follow another assignment, use `./bin/wf subscribe 11 --request follow-11`.
Creation and subscription [wake your idle root](../config/README.md#subscription-wakes)
when work blocks, integrates or is verified as already satisfied.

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

All blocked questions stay discoverable via `./bin/wf list`, including those held by other conversations.
Use `./bin/wf show ID` for the current reference. Acquire before intervening:

```sh
./bin/wf acquire 9 --ref int_CURRENT --request handle-9
# Use the NEW reference from acquire.
./bin/wf resolve 9 --ref int_NEW --decision 'Retain the agreed invoice fields' \
  --basis 'Owner clarified retention scope' --file /path/to/amended.md \
  --authorized 'Owner approved revised terms' --request answer-9
```

Use `--retry` instead of `--file` only for an operational retry without a contract change. A hold
survives inactivity and restarts. `release` gives it up. `takeover` or `resolve --takeover` requires
explicit owner direction or a definitive answer to that question. Never automatically resubmit an
old answer under a new reference. Clarifications do not authorize new implementation while blocked.

`revise` and `withdraw` require the observed revision and, if blocked, its current reference. Check
the response before assuming a pending integration stopped. See `./bin/wf help` for flags.
Review pending accounts in `./bin/wf list`. After presenting one in a visible reply, verify that reply on
the next owner turn or obtain explicit acknowledgement, then `./bin/wf ack ID --shown TEXT --request ID`.
The live objective disappears on closure. Git carries the durable rationale for changes. No completed
objective archive or Telegram integration.

Releases are manual. Record failures with `./bin/wf hold --reason TEXT --request ID`. The daemon cannot
observe manual failures. Place a hold **before** release to pause integration across the workspace. After verifying the
fix or revert, run `./bin/wf clear-hold REFERENCE --evidence TEXT --request ID`.
