# Objective workflow

Discuss a change with an OpenCode orchestrator, then authorize an independent worker
and reviewer. They choose and run tests under your project’s engineering standards.
The daemon verifies the approved Git revision and integrates locally. Each project
has its own Git history in `repositories/<folder>/main/`. One daemon manages
the workspace queue and assigns IDs across repositories.

**Already installed?** [Check the upgrade instructions](../config/README.md#upgrade).
Save any local files that overlap the new guides or source directories.

## Install

Linux, Bun 1.4, Git 2.54+ with named hooks, `flock`, and OpenCode V2 (tested against 2.6.7).
No build or dependency install. The daemon uses the same local OpenCode service as the CLI.
Use a disposable project first. This tool runs agents and project code as your user.

Clone this repository as your workspace and run from its root:

```sh
./bin/test
git clone <project-url> repositories/shop/main   # ordinary checkout with an initial commit
# Optional second project:
git clone <another-url> repositories/pay/main
./bin/setup
./bin/wf help
```

The same layout applies to one project. Rerun `./bin/setup` after adding repositories.
Review the optional [settings](../config/README.md#settings).
Run `./bin/wf status` to start coordination. Never run `git clean` in the
workspace root: ignored files include all projects.

## Get started

If you already had an `opencode.json`, [enable the plugin](../config/README.md#opencode).
Start OpenCode in the workspace root and ask the orchestrator to inspect or delegate work.
Discuss the outcome and authorize work when ready. Use [one background team call](../objectives/README.md#one-background-team-call) for reviewed local delivery. Follow progress with
`./bin/wf list` or open `objectives/` in your editor. Use `./bin/wf stop`
to pause coordination and `./bin/wf start` to resume.

Commands print concise text. Use `./bin/wf show ID` for the full contract.
For automation, append `--json` to reads or mutations (for example,
`./bin/wf show 9 --json`). It changes only the successful result on stdout;
errors stay on stderr. For commands with request IDs, you can switch formats on retry.

- [Objectives, decisions and local integration](../objectives/README.md)
- [Project files in new worktrees](../templates/README.md)
- [Settings, integration hooks and updates](../config/README.md)
