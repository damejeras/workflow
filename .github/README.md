# Conversational engineering teams

Start OpenCode in this workspace and discuss the result you want. On your
explicit direction the orchestrator can commission a worker and independent
reviewer. They share a fresh Git worktree. The worker's public replies come
back to the original conversation. You and the orchestrator decide what to
do with the result. The branch, worktree and both sessions remain available.

**Upgrading?** [Drain and stop the old version first](../config/README.md#upgrade).

## Install

Use Linux with Bun 1.4, Git 2.54 (named hooks), and OpenCode 2.6.7 with Code
Mode. Use one shared local OpenCode service for the CLI and workspace. The
plugin needs tool-capable chat models from different families and Jev decision
model access. Check the [settings and trust assumptions](../config/README.md).
Use trusted projects and providers: hooks and agents run with your permissions.

Clone this repository as the workspace. From its root:

```sh
./bin/test
git clone <project-url> repositories/shop/main
./bin/setup
opencode
```

Use an ordinary checkout with an initial commit. Repeat setup for additional
projects under `repositories/<folder>/main`. Never run `git clean` in the
workspace: ignored files include projects and local settings.

Try “Delegate this to an engineering pair in shop: …” with the outcome, scope
and how to verify it. Ask the orchestrator to check the worker's evidence or
follow up in the same team. There is no automatic integration or cleanup.

- [Delegation, followups and recovery](../objectives/README.md)
- [Project templates](../templates/README.md)
- [Configuration, upgrade and isolated tests](../config/README.md)
