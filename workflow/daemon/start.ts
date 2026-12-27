import { existsSync, unlinkSync } from "node:fs"
import { Store } from "../storage/store"
import { gitProject } from "../delivery/git"
import { openCode } from "../opencode/client"
import { Coordinator } from "./reconcile"
import { Service } from "./service"
import { root, settings, directory, socket } from "../settings"

process.umask(0o077)
const config = settings()
if (!existsSync(`${root}/worktrees/main/.git`))
  throw new Error("Run ./.workflow/setup with a project first")
const store = new Store(`${directory}/workflow.sqlite`)
const engine = new Coordinator(root, store, config, gitProject(root), openCode)
const service = new Service(engine)
service.publish()

// This entry point runs under the workspace flock held by the CLI.
if (existsSync(socket)) unlinkSync(socket)
const server = Bun.serve({
  unix: socket,
  maxRequestBodySize: 256 * 1024,
  async fetch(req, server) {
    server.timeout(req, 0)
    try {
      if (req.method !== "POST") return new Response(null, { status: 405 })
      const command = await req.json()
      const result = await service.handle(command)
      return Response.json({ result })
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : "Invalid command" },
        { status: 400 },
      )
    }
  },
})

const running = new Set<Promise<void>>()
function poll() {
  const job = engine
    .tick()
    .catch((error) => console.error("ERROR: workflow reconciliation", error))
    .finally(() => {
      service.publish()
      running.delete(job)
    })
  running.add(job)
}
poll()
const interval = setInterval(poll, config.pollSeconds * 1000)
console.log(`Workflow daemon ready: ${root}`)
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  clearInterval(interval)
  await Promise.allSettled([...running])
  await server.stop()
  store.db.close()
}
process.on("SIGTERM", stop)
process.on("SIGINT", stop)
