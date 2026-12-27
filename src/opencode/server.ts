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

async function context(id: string, received?: string) {
  const args = received ? ["--received", received] : []
  const child = Bun.spawn([`${workspace}/bin/wf`, "context", "--session", id, ...args], {
    cwd: workspace,
    stdout: "pipe",
    stderr: "ignore",
    timeout: 2_000,
  })
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
  return code === 0 ? output.trim() : ""
}

export async function register(ctx: PluginContext, lookup = context) {
  if (ctx.location.directory !== workspace) return
  await ctx.session.hook("context", async event => {
    try {
      const data = await ctx.session.get({ sessionID: event.sessionID })
      if (!eligibleRoot(data, event.sessionID, workspace)) return
      const guidance = await Bun.file(join(import.meta.dir, "orchestrator.md")).text()
      event.system.push({ type: "text", text: guidance })
      // Only the daemon knows which exact roots opted in, including after a fork.
      const text = await lookup(event.sessionID)
      if (!text) return
      event.system.push({ type: "text", text })
      const last = [...text.matchAll(/^<event id="(\d+)"/gm)].at(-1)
      if (last) await lookup(event.sessionID, last[1])
    } catch {
      // Awareness is optional; a failed lookup must not interrupt a model call.
    }
  })
}

export default {
  id: "objective-workflow",
  async setup(ctx: PluginContext) {
    await register(ctx)
  },
}
