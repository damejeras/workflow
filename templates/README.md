# Project files in new worktrees

Put optional files such as `AGENTS.md` in `templates/<folder>/` for the
corresponding `repositories/<folder>/main`. For example, only sibling worktrees
of `repositories/shop/main` get `templates/shop/AGENTS.md`. There is no shared
fallback. Keep project instructions out of shared ancestor directories.
A top-level `README.md` in each template set is skipped; `docs/README.md`
is copied. Setup registers a named Git hook alongside project hooks. On a new linked checkout, including `git worktree add`,
it recursively copies regular files and dotfiles, **replacing even tracked files**.
Symlinks, `.git` entries and file/directory conflicts are skipped. Missing or empty
templates are fine. Setup and upgrades leave your templates and primary checkout
files alone. Switching branches and resuming assignments never refresh copies.

The project controls ignores and staging. Check `git status` before staging.
Both peers start with the copies present. Review tracked edits and
new files alongside other changes. Setup and delegation do not stage them.
