# Project files in new worktrees

Put optional files such as `AGENTS.md` in `templates/<folder>/` for the
corresponding `repositories/<folder>/main`. For example, only delegated worktrees
of `repositories/shop/main` get `templates/shop/AGENTS.md`. There is no shared
fallback. OpenCode can also load the workspace [AGENTS.md](../AGENTS.md)
alongside a worktree's file. Keep project instructions out of shared
ancestor directories.
A top-level `README.md` in each template set is skipped; `docs/README.md`
is copied. After Git and any project hooks finish, delegation validates the
new team checkout and recursively copies regular files and dotfiles, **replacing even tracked files**.
Symlinks, `.git` entries and file/directory conflicts are skipped. Missing or empty
templates are fine. The workflow leaves primary files alone and installs no
Git hooks. Manual `git worktree add` gets no workflow templates. Switching
branches and retrying assignments never refresh copies.

The project controls ignores and staging. Check `git status` before staging.
Both peers start with the copies present. Review tracked edits and
new files alongside other changes. Delegation does not stage them.
