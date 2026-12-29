import { join, resolve } from "node:path"
import { eligibleRoot, type Session } from "./client"

type Context = {
  sessionID: string
  system: { type: "text"; text: string }[]
}

type PluginContext = {
  location: { directory: string }
  session: {
    get(input: { sessionID: string }): Promise<Session>
    hook(name: "context", callback: (event: Context) => Promise<void>): Promise<unknown>
  }
}

const workspace = resolve(import.meta.dir, "../..")

export async function register(ctx: PluginContext) {
  if (ctx.location.directory !== workspace) return
  await ctx.session.hook("context", async event => {
    try {
      const data = await ctx.session.get({ sessionID: event.sessionID })
      if (!eligibleRoot(data, event.sessionID, workspace)) return
      const guidance = await Bun.file(join(import.meta.dir, "orchestrator.md")).text()
      event.system.push({ type: "text", text: guidance })
    } catch {
      // Guidance is optional; a failed lookup must not interrupt a model call.
    }
  })
}

export default {
  id: "objective-workflow",
  async setup(ctx: PluginContext) {
    await register(ctx)
  },
}
