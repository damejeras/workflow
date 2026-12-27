import { existsSync, unlinkSync } from "node:fs"
import { Store } from "../storage/store"
import { gitProject } from "../delivery/git"
import { openCode } from "../opencode/client"
import { Coordinator } from "./reconcile"
import { Service } from "./service"
import { root, directory, socket } from "../settings"
import { configure, lock, resume, stopped } from "./control"

process.umask(0o077)
const owner = lock("daemon")
if (owner === undefined) throw new Error("Workspace daemon lock already held")
if (stopped()) throw new Error(resume)
const config = configure()
const store = new Store(`${directory}/workflow.sqlite`)
const engine = new Coordinator(root, store, config, gitProject(root, owner), openCode, stopped)
const service = new Service(engine)
service.publish()

if (existsSync(socket)) unlinkSync(socket)
const server = Bun.serve({
  unix: socket,
  maxRequestBodySize: 256 * 1024,
  async fetch(req, server) {
    server.timeout(req, 0)
    try {
      if (req.method === "GET") return new Response(null, { status: 204 })
      if (req.method !== "POST") return new Response(null, { status: 405 })
      if (stopping || stopped()) throw new Error("Workflow stopping")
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
  if (stopped()) return
  const job = engine
    .tick()
    .catch((error) => console.error("ERROR: workflow reconciliation", error))
    .finally(() => {
      service.publish()
      running.delete(job)
    })
  running.add(job)
}
let stopping = false
poll()
const interval = setInterval(poll, config.pollSeconds * 1000)
console.log(`Workflow daemon ready: ${root}`)
const watch = setInterval(() => {
  if (stopped()) void stop()
}, 250)
async function stop() {
  if (stopping) return
  stopping = true
  clearInterval(interval)
  clearInterval(watch)
  await Promise.allSettled([...running, server.stop()])
  store.db.close()
}
process.on("SIGTERM", stop)
process.on("SIGINT", stop)
