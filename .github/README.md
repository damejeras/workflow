# Conversational engineering teams

Start OpenCode in this workspace and discuss the result you want. On your
explicit direction the orchestrator can commission a worker and independent
reviewer. The worker is a child of the orchestrator and the reviewer a child of
the worker. They share a fresh Git worktree. They discuss code locations and resolve findings
in their sessions. The worker's final results come
back to the original conversation. You and the orchestrator decide what to
do with the result. The branch, worktree and both sessions remain available.

**Upgrading?** [Drain and stop the old version first](../config/README.md#upgrade).

## Install

Use Linux with Bun 1.4, Git 2.54, and OpenCode 2.6.7 with Code
Mode. Use one shared local OpenCode service for the CLI and workspace. The
plugin needs tool-capable chat models from different families and Jev decision
model access. Check the [settings and trust assumptions](../config/README.md).
Use trusted projects and providers: hooks and agents run with your permissions.

Clone this repository as the workspace and run `opencode` at its root.
OpenCode automatically discovers the tracked plugin in
`.opencode/plugins/workflow/`, even in an empty workspace. No workflow
configuration or installation command is required.

Add a project from another terminal at the workspace root, even while
OpenCode is running:

```sh
git clone <project-url> repositories/shop/main
```

Use an ordinary checkout with its own `.git` directory and an initial commit.
Each delegation looks up `repositories/<folder>/main` directly. Never run `git clean` in the
workspace: ignored files include projects and local settings.

Try “Delegate this to an engineering pair in shop: …” with the outcome, scope
and how to verify it. Ask the orchestrator to check the worker's evidence or
follow up in the same team. There is no automatic integration or cleanup.

## Editing instructions

Start with [AGENTS.md](../AGENTS.md) for shared workspace rules. OpenCode
loads each role from a native agent definition:

- [Orchestrator](../.opencode/agents/orchestrator.md): owner conversations and commissioning.
- [Worker](../.opencode/agents/worker.md): implementation and review requests.
- [Reviewer](../.opencode/agents/reviewer.md): independent checks and decisions.

The plugin selects the orchestrator by default at the workspace root and
assigns the other roles when creating a team. Keep project conventions in
the project's own `AGENTS.md` or its [template](../templates/README.md).

## Further reading

- [Delegation, followups and recovery](../objectives/README.md)
- [Project templates](../templates/README.md)
- [Configuration, upgrade and isolated tests](../config/README.md)
