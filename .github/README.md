# Objective workflow

Discuss a change with an OpenCode orchestrator, then authorize an independent worker
and reviewer. They choose and run tests under your project’s engineering standards.
The daemon verifies the approved Git revision and integrates locally. Your project
has its own Git history in `worktrees/main/`.

**Already installed?** [Upgrade before checking out this version](../config/README.md#upgrade).
Save any local files that overlap the new guides or source directories.

## Install

Linux, Bun 1.4, Git 2.54+ with named hooks, `flock`, and OpenCode V2 (tested against 2.6.7).
No build or dependency install. The daemon uses the same local OpenCode service as the CLI.
Use a disposable project first. This tool runs agents and project code as your user.

Clone this repository as your workspace and run from its root:

```sh
./bin/test
git clone <project-url> worktrees/main   # ordinary checkout with an initial commit
./bin/setup
./bin/wf help
```

Review the optional [settings](../config/README.md#settings).
Run `./bin/wf status` to start coordination. Never run `git clean` in the
workspace root: ignored files include the entire project.

## Get started

If you already had an `opencode.json`, [enable the plugin](../config/README.md#opencode).
Start OpenCode in the workspace root and ask the orchestrator to attach.
Discuss the outcome and authorize work when ready. Follow progress with
`./bin/wf list` or open `objectives/` in your editor. Use `./bin/wf stop`
to pause coordination and `./bin/wf start` to resume.

- [Objectives, decisions and local integration](../objectives/README.md)
- [Project files in new worktrees](../templates/README.md)
- [Settings, integration hooks and updates](../config/README.md)
