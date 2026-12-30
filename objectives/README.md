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

The root sees a team introduction before the two assignments go out.
Introduce both full session IDs, worktree and branch to the owner. The call
returns `{team, worker, reviewer, branch, worktree}` after dispatch. The
pair may still be working. They assess the current primary, discuss directly
and independently review an exact commit and message or unchanged revision.
See [worker](../src/agents/worker.md) and [reviewer](../src/agents/reviewer.md)
instructions. Review is a professional responsibility; the plugin doesn't
record approvals or change primary.

Worker questions and reports arrive as queued updates. They carry no owner
authority and need no routine acknowledgment. Consult the owner before
changing scope. To follow up, use the worker ID:

```js
return await tools.opencode.session.prompt({sessionID: worker, text: "Which checks passed?", queue: true})
```

## Recovery

Use OpenCode session history and inboxes, `git -C repositories/shop/main
worktree list` and `git status` in the linked checkout. Reopen the workspace
root after service restart: activation scans retained history for missed
worker updates, without sending assignments. Delivery uses stable synthetic
message IDs and targets only the original eligible root. If the introduction
can't be identified there, notifications are passive. Deleted history cannot
be reconstructed. Keep both sessions and the original root.

An explicit retry from the same root with identical repository and objective
(including whitespace) addresses the same pair across calls. It checks Git
links, directory identities, branch, session metadata, models and assignment
receipts before resuming missing dispatch. An interruption before the first
session is recorded can leave an unverified checkout with missing or partial
templates. Retry refuses to overwrite it. A collision, moved
checkout, changed setup or inconsistent history can also prevent recovery.
Inspect the original files and sessions with the owner. Never claim or erase
a matching path based on its name. No background process repairs or removes
teams. A different root or changed text addresses different work.
