# My engineering workspace

> **Me:** I picked medium, switched the shirt to green and got “Out of stock”
> at checkout. Could we hide sizes we don't have?
>
> **Agent:** I tried that shirt in `shop`. Green only comes in small and
> large. The size picker already knows medium is sold out, but changing
> color keeps the old selection. Hiding medium would leave me wondering
> whether we even make it. I'd keep it visible, mark it sold out and clear
> the selection. Keep the size if it's still available.
>
> **Me:** Where would that live?
>
> **Agent:** In the product page's existing picker, using the stock data
> it already gets. Require a valid size before Add to cart lights up.
> Keep the server check in case the last one sells while I'm looking.
>
> **Me:** Yes, do that.
>
> **Agent:** I'll put a team on it in a separate checkout.
>
> **Agent:** The reviewer caught a keyboard shortcut that still selected
> medium. That's fixed and the revised commit passed review. I tried your
> shirt again: switching to green cleared medium, Tab skipped it and I
> couldn't add the shirt until I picked a size. Large stayed selected
> across both colors. The storefront tests passed. I used local stock
> data. Your checkout hasn't moved.
>
> **Me:** Merge it.
>
> **Agent:** Fast-forwarded `shop/main` to the reviewed commit and removed
> the team's worktree and local branch. Nothing pushed.

That's an example of a conversation I'd start at the workspace root.
[AGENTS.md](../AGENTS.md) is how I want us to work together.
[The team protocol](../objectives/README.md) is for the agents.

## A fresh workspace

I use Linux, Git 2.54, Bun 1.4 and OpenCode 2.6.7 with Code Mode and a
shared local service. The [workflow plugin](../.opencode/plugins/workflow/index.ts)
loads automatically. Teams need [model access](../config/README.md).

```sh
git clone -o upstream git@github.com:damejeras/workflow.git machine
cd machine
basename "$PWD" > .git/opencode
opencode
```

I give each workspace a distinct folder name and write that name as its
OpenCode project ID **before first launch**. On OpenCode 2.6.7, naming the
remote `upstream` avoids grouping workspaces by `origin`. The cloned branch
still tracks its remote branch, so plain `git pull` works.

From another terminal at the workspace root:

```sh
git clone <project-url> repositories/shop/main
```

`main` is the primary checkout directory. It needs its own `.git` directory
and at least one commit. A team works next door, for example in
`repositories/shop/team-disable-sold-out-sizes`, with optional
[project templates](../templates/README.md).

**Never run `git clean` at the workspace root.** Git ignores whole projects,
local settings and team records here.
