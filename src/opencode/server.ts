import { review } from "./review"
import { root } from "../settings"
import { eligible, request, type Sessions } from "./client"
import { delegation } from "./delegate"
import { forwarding, type Events } from "./forward"

type Context = {
  sessionID: string
  messages: Parameters<ReturnType<typeof delegation>["observe"]>[1]
  system: { type: "text"; text: string }[]
}
type PluginContext = {
  location: { directory: string }
  event: Events
  agent: { transform(fn: (editor: { default(id: string): void }) => void): Promise<unknown> }
  tool: { transform(fn: (editor: {
    namespace(input: { name: string; description: string }): void
    add(tool: ReturnType<typeof delegation>["tool"] | ReturnType<typeof review>["feedback" | "hand"]): void
  }) => void): Promise<unknown> }
  session: Sessions & {
    hook(name: "experimental.idle", callback: ReturnType<typeof review>["idle"]): Promise<unknown>
    hook(name: "context", callback: (event: Context) => Promise<void>): Promise<unknown>
  }
}

export default {
  id: "objective-workflow",
  async setup(ctx: PluginContext) {
    const catalog = (directory: string) =>
      request("model?" + new URLSearchParams({ "location[directory]": directory }))
    if (ctx.location.directory !== root) {
      if (ctx.location.directory.startsWith(root + "/repositories/")) {
        const tool = review(root, ctx.session, catalog)
        await ctx.tool.transform(editor => {
          editor.add(tool.feedback)
          editor.add(tool.hand)
        })
        await ctx.session.hook("context", async event => {
          const text = await tool.context(event.sessionID)
          if (text) event.system.push({ type: "text", text })
        })
        await ctx.session.hook("experimental.idle", tool.idle)
      }
      return
    }
    // A configured default_agent would also apply inside nested projects.
    await ctx.agent.transform(editor => editor.default("orchestrator"))
    const team = delegation(root, ctx.session, catalog)
    await ctx.tool.transform(editor => {
      editor.namespace({ name: "team", description: "Independent engineering pairs" })
      editor.add(team.tool)
    })
    await ctx.session.hook("context", async event => {
      const { sessionID } = event
      if (!eligible(await ctx.session.get({ sessionID }), sessionID, root)) return
      team.observe(sessionID, event.messages)
    })
    const updates = forwarding(root, ctx.session)
    const stop = new AbortController()
    void updates.listen(ctx.event, stop.signal).catch(error => {
      if (!stop.signal.aborted) console.error("Team events unavailable", error)
    })
    void updates.recover().catch(error => console.error("Team history unavailable", error))
    return () => stop.abort()
  },
}
