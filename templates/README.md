# Project files in new worktrees

Put optional files such as `AGENTS.md` in `templates/` at the workspace root.
Only this top-level guide is tracked and excluded from distribution.
For example, `templates/docs/README.md` becomes `docs/README.md`, while
the project's root README stays intact. Setup registers a named Git hook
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

## Earlier layouts

Before updating, save any local edits to root `AGENTS.md` and `.workflow/templates/`
outside those paths. Keep project files already in main and existing worktrees.
Select the files you want for future assignments and copy them into `templates/`
without replacing existing choices. Review old workflow-generated entries in
`worktrees/main/.git/info/exclude` and remove only those you no longer want.
Remove stale orchestration copies or imports (including `CLAUDE.md` references),
old template instruction paths and any parent `worktrees/opencode.json` or
`assignment.md` workaround after preserving unrelated configuration. Rerun
`./bin/setup` and follow the [upgrade instructions](../config/README.md#upgrade). Start fresh sessions to
avoid instructions retained in old conversations.

Finish existing assignments before updating if practical. Older worktrees lack
copy records, so no-change cleanup preserves leftover template files and may
report an error. Check `./bin/wf list`, inspect the affected worktree and move any
leftover copies you want to keep somewhere safe. Once you have accounted for
all changes and removed unwanted copies, run `./bin/wf retry-cleanup NAME --request ID`.
