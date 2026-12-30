# Commissioning a pair

Only with explicit owner direction, from an independent workspace root,
run a background Code Mode script:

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

The introduction exposes both session IDs, worktree and branch to the root
before work starts. Give them to the owner. The call returns
`{team, worker, reviewer, branch, worktree}`. OpenCode creates a worker child
of the original root, moves it into the validated checkout and creates its
reviewer child there. Both use `build` with explicit session rules in addition to agent and
project defaults. Parent overrides are not inherited. Direct edits to
`*.git` (including the worktree link) are denied for the worker and all
direct edits are denied for the reviewer. The reviewer can still write via
the shell; use trusted reviewers and check Git before and after each round.
Only the worker gets the assignment. The initial templates can change tracked files;
review those changes.

## Review and oversight

The [worker](../src/agents/worker.md) uses the direct `team_review` tool in the
foreground with a distinct short request ID per round and supporting evidence.
The tool waits up to 30 minutes for the reviewer. It runs outside Code Mode,
so the two-minute script background threshold does not apply. Use a clean
checkout at primary or one commit directly on primary. The tool records the objective, evidence, current primary and
exact Git candidate including the message in the [reviewer](../src/agents/reviewer.md)
prompt. It checks the answer in that prompt's turn and rechecks Git.
OpenCode delivers the last reply to the parent at idle. The tool returns
receipt IDs; when a queued question displaced the reviewer's decision, the
tool supplies the missing text. Check the actual reply for explicit approval
of this revision and message or verification of the unchanged revision.
Tool status alone proves neither. Recheck clean status, HEAD and primary;
obtain fresh review after any revision or primary change.

The root receives the worker's final result. Pending permissions and forms
on either child are signaled separately; inspect the original request by ID.
All are data without owner authority. From the root, use either full ID:

```js
return await tools.opencode.session.prompt({sessionID: reviewer, text: "Which checks passed?", queue: true})
```

Inspect either session directly in OpenCode or use `opencode api get
/api/session/ID` and `opencode api get '/api/session/ID/message?order=asc&limit=100'`
(follow cursors). Read oversight answers in the addressed history. The
reviewer's parent remains the worker; oversight does not issue a receipt.

## Recovery

Keep the original root, both IDs, inboxes, histories and ignored workspace
`.team-<team>.json` identity record. **Deleting a parent recursively deletes
its children**: deleting the root loses both sessions; deleting the worker
loses its reviewer. Do not delete, reparent or overwrite anything to retry.

After an interruption or restart, reopen the workspace root. Inspect history,
`/api/session/ID/inbox`, pending permissions/forms, `git worktree list` in
primary and `git status` in the team checkout. Resolve staged reverts with
the owner first: OpenCode may suppress native child delivery during a revert.
Startup checks pending requests; it never reassigns work. A missed native
result remains in child history. If commissioning was interrupted (including
the 60-second introduction deadline), explicitly retry from the same root
with the identical repository and objective including whitespace. This
revalidates identities, models, roles, links and receipts, and resumes only
missing steps. An interruption before recording a prepared checkout may
leave unverified files. Stop for owner inspection on any mismatch, legacy
peer team or unverified checkout.

A review timeout leaves the reviewer intact. Inspect both sessions under
the original IDs. Ask the same worker to recover using the identical request
ID and evidence; it checks retained and queued prompts before sending.
If the reviewer turn itself was interrupted, failed, empty or malformed,
resolve the cause and use a new request ID once the reviewer is idle.
A changed candidate, primary or evidence needs a new request ID. Never
infer approval from silence, a failed turn or an unrelated answer. If still
blocked, report the IDs, evidence and specific blocker to the owner.
