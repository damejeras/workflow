# Conversational engineering teams

Start OpenCode in this workspace and discuss the result you want. On your
explicit direction, the current conversation can commission a worker and
an independent reviewer. They share a fresh Git worktree. The final result
returns to your conversation for you to decide what to do next. The branch, worktree and both sessions remain available.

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
and how to verify it. Ask for a check of the worker's evidence or
follow up with the same team. There is no automatic integration or cleanup.

## Editing instructions

[AGENTS.md](../AGENTS.md) contains shared rules and instructions for owner
conversations at the workspace root. OpenCode uses your usual default agent.
The plugin assigns two specialized roles when creating a team:

- [Worker](../.opencode/agents/worker.md): implementation and review requests.
- [Reviewer](../.opencode/agents/reviewer.md): independent checks and decisions.

Keep project conventions in
the project's own `AGENTS.md` or its [template](../templates/README.md).

## Further reading

- [Delegation, followups and recovery](../objectives/README.md)
- [Project templates](../templates/README.md)
- [Configuration, upgrade and isolated tests](../config/README.md)
