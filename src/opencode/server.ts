import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { review } from "./review"
import { root } from "../settings"
import { request, type Sessions } from "./client"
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
  tool: { transform(fn: (editor: {
    namespace(input: { name: string; description: string }): void
    add(tool: ReturnType<typeof delegation>["tool"] | ReturnType<typeof review>["feedback" | "hand"]): void
  }) => void): Promise<unknown> }
  session: Sessions & {
    hook(name: "experimental.idle", callback: ReturnType<typeof review>["idle"]): Promise<unknown>
    hook(name: "context", callback: (event: Context) => Promise<void>): Promise<unknown>
  }
}

export async function addTaste(workspace: string, system: Context["system"]) {
  const path = join(workspace, "TASTE.md")
  const essay = await readFile(path, "utf8").catch(() => "")
  if (!essay.trim()) return

  const source = `Instructions from: ${path}`
  const existing = system.map(part => part.text).join("\n").replaceAll("\r\n", "\n")
  if (existing.split("\n").includes(source) || existing.includes(essay.trim().replaceAll("\r\n", "\n"))) return
  system.push({ type: "text", text: `${source}\n${essay}` })
}

export default {
  id: "objective-workflow",
  async setup(ctx: PluginContext) {
    const catalog = (directory: string) =>
      request("model?" + new URLSearchParams({ "location[directory]": directory }))
    const { directory } = ctx.location
    if (directory.startsWith(root + "/repositories/")) {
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
    const team = delegation(root, ctx.session, catalog)
    await ctx.tool.transform(editor => {
      editor.namespace({ name: "team", description: "Independent engineering pairs" })
      editor.add(team.tool)
    })
    await ctx.session.hook("context", async event => {
      team.observe(event.sessionID, event.messages)
      await addTaste(root, event.system)
    })
    const updates = forwarding(root, ctx.session, undefined, directory)
    const stop = new AbortController()
    void updates.listen(ctx.event, stop.signal).catch(error => {
      if (!stop.signal.aborted) console.error("Team events unavailable", error)
    })
    void updates.recover().catch(error => console.error("Team history unavailable", error))
    return () => stop.abort()
  },
}
