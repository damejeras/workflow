# What lands in a new team checkout?

I can give the `shop` team project instructions without putting them in
every project's path. Here's what `templates/shop/` would do when I
commission [Disable sold-out sizes](../objectives/README.md):

| Under `templates/shop/` | Under `repositories/shop/team-disable-sold-out-sizes/` |
| --- | --- |
| `AGENTS.md` | Replaces `AGENTS.md`, **even if Git tracks it** |
| `.env.test` | Copied like any other regular file |
| `README.md` | Skipped, so I can keep notes about the templates here |
| `docs/README.md` | Copied; only the top-level README is special |

Both agents see the copies. OpenCode can also load the workspace
[AGENTS.md](../AGENTS.md), so I keep project rules out of shared ancestor
directories. The folder name selects the templates. There's no fallback
if `templates/shop/` is missing or empty.

Delegation copies once, after Git finishes its hooks and the plugin checks
the new worktree. It skips symlinks, `.git` entries and file/directory
conflicts. It leaves `repositories/shop/main` alone. Manual worktree
creation, branch switches and retries don't apply templates.

Nothing is staged by the copy. The project's ignore rules apply. Check
`git status` and `git diff` before starting: a tracked replacement may
already be in the diff. Account for those changes before staging work;
don't silently commit local instructions or discard unrelated files.
