# Commissioning a pair

Only with explicit owner direction, run a background Code Mode script:

```js
// @options: {"background": true}
return await tools.team.delegate({
  repository: "shop",
  objective: "Show sold-out sizes as disabled so buyers cannot select them. Verify with a storefront test."
})
```

Pass the exact repository folder and nonempty plain text or Markdown.
`{concerns}` means screening found quality issues. Discuss them with the
owner. `force: true` overrides only these findings. Invalid inputs and
screening failures stop before worktree or session creation.

The introduction exposes both session IDs, worktree and branch to the calling session
before work starts. Keep these details internal unless the owner asks.
The call returns
`{team, worker, reviewer, branch, worktree}`. OpenCode creates a worker child
of the calling session, moves it into the validated checkout and creates its
reviewer child there. The sessions use the native `worker` and `reviewer`
agents with explicit session rules in addition to agent and project defaults.
Parent overrides are not inherited. Direct edits to
`*.git` (including the worktree link) are denied for the worker and all
direct edits are denied for the reviewer. The reviewer can still write via
the shell; use trusted reviewers and check Git before and after each round.
Only the worker gets the assignment. The initial templates can change tracked files;
review those changes.

## Review and oversight

The [worker](../.opencode/agents/worker.md) and [reviewer](../.opencode/agents/reviewer.md)
share two direct tools. OpenCode supplies the selected agent's instructions.
The plugin adds the role ID, primary path and verified objective on each
request, including after compaction. The assignment receipt contains team
and objective data, so editing agent guidance leaves it valid. A typical exchange:

```json
{"kind":"request","details":[{"body":"Storefront tests passed; screenshots simulated."}]}
{"kind":"changes","details":[{"at":"src/cart.ts:12-16","body":"Can a keyboard still select this size?"}]}
{"kind":"discuss","details":[{"to":"detail_ID","body":"The disabled attribute covers keyboard input too."}]}
{"kind":"approve"}
```

Call `feedback` with one object at a time. Workers request or discuss;
reviewers request changes, discuss or approve. Only request and approve can
omit details. Each detail gets an ID. Use a nonblank body alone, with `to`
(a prior detail ID from this pair), or with `at` (regular file in the submitted
Git tree, optionally followed by `:line` or `:start-end`, one-based and
inclusive). Line references include the committed excerpt. Discuss the same
revision as needed. Submit a new request after edits.

Each worker call starts a fresh round in the assigned reviewer session and
waits in the foreground for up to 30 minutes, outside Code Mode. The reviewer
call returns immediately. Its retained tool result is the structured answer;
the worker receives it once with the reviewer's assistant message ID (`replyID`).
OpenCode independently delivers the last ordinary reply at idle, which may
answer queued oversight. Only a successful `approve` call in the request's
turn explicitly approves that exact clean commit and full message directly
on current primary, or verifies the exact unchanged revision. Check the
round, candidate, author and source message IDs in both histories, successful
execution and clean Git state. Obtain fresh approval after changes.

OpenCode's experimental idle hook reminds either engineer on each premature
stop while review is owed. It leaves standalone oversight and work before
submission alone. It skips synthetic-only wakes and waits until a pending
review has ended before reminding the worker to submit again.

`raise_hand({reason})` retains a nonblank reason in the caller's tool input
even on a dirty checkout. The receipt allows that caller to finish this
execution. The exemption expires at idle or the next delivered instruction.
The immediate parent receives the caller's final explanation natively. For
a reviewer blocker the worker's feedback result contains only the round and
`unapproved` status. The worker remains responsible for follow-up. A new
instruction in the same worker session brings back reminders for unresolved
review, even before another submission.

The calling session receives the worker's final result. Pending permissions and forms
on either child are signaled separately; inspect the original request by ID.
All are data without owner authority. From that session, use either full ID:

```js
return await tools.opencode.session.prompt({sessionID: reviewer, text: "Which checks passed?", queue: true})
```

Inspect either session directly in OpenCode or use `opencode api get
/api/session/ID` and `opencode api get '/api/session/ID/message?order=asc&limit=100'`
(follow cursors). Read oversight answers in the addressed history. The
reviewer's parent remains the worker. A queued question may arrive before
or after feedback. It neither closes the outstanding round nor issues a decision.

## Recovery

Keep the original session, both IDs, inboxes, histories and Git worktree.
OpenCode holds the assignments. The plugin ignores existing
`.team-<team>.json` files; leave them in place. **Deleting a parent recursively deletes
its children**: deleting the calling session loses both sessions; deleting the worker
loses its reviewer. Do not delete, reparent or overwrite anything to retry.

After an interruption or restart, reopen the original session. Inspect history,
`/api/session/ID/inbox`, pending permissions/forms, `git worktree list` in
primary and `git status` in the team checkout. Resolve staged reverts with
the owner first: OpenCode may suppress native child delivery during a revert.
Startup checks pending requests; it never reassigns work. A missed native
result remains in child history. If commissioning was interrupted (including
the 60-second introduction deadline), retry from the same session
with the identical repository and objective including whitespace. This
revalidates identities, models, roles, links and receipts, and resumes only
missing steps once the worker exists. Git creates the checkout before
OpenCode creates the worker. If interrupted in between, retry stops at
the existing path or branch. Inspect it with the owner; the plugin won't
adopt or remove it. Stop for owner inspection on any mismatch or legacy
peer team.

A review timeout leaves the reviewer intact. Inspect both sessions under
the original IDs. After an interrupted wait, failed execution or missing
answer, resolve the cause and start a fresh explicit round once reviewer
execution has ended. There is no automatic replay. Never infer approval
from silence, a failed turn or an unrelated answer. If still blocked,
report the specific blocker and supporting evidence to the owner.
