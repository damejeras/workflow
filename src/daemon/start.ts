import { existsSync, unlinkSync, writeFileSync } from "node:fs"
import { Store } from "../storage/store"
import { gitProject } from "../delivery/git"
import { openCode } from "../opencode/client"
import { Coordinator } from "./reconcile"
import { Service } from "./service"
import { root, directory, socket } from "../settings"
import { configure, lock, resume, stopped } from "./control"
import { runtime, running } from "./versions"
import { Updates } from "./updates"

process.umask(0o077)
const config = configure()
if (process.argv[2] === "validate") {
  const store = new Store(process.argv[3])
  store.list()
  store.hold()
  store.db.close()
  const cli = Bun.spawnSync([`${runtime}/bin/wf`, "help"], { stdout: "pipe", stderr: "inherit", timeout: 5000 })
  if (cli.exitCode || !cli.stdout.toString().includes("Usage:")) throw new Error("Cannot load candidate CLI")
  console.log(running)
} else {
  serve()
}

function serve() {
  const owner = lock("daemon")
  if (owner === undefined) throw new Error("Workspace daemon lock already held")
  if (stopped()) throw new Error(resume)
  let store: Store
  try {
    store = new Store(`${directory}/workflow.sqlite`)
  } catch (error) {
    console.error("Workflow storage unavailable", error)
    process.exit(78)
  }
  const engine = new Coordinator(root, store, config, repository => gitProject(root, repository, owner), openCode, stopped)
  const service = new Service(engine)
  const updates = new Updates(store.db)
  service.publish()

  if (existsSync(socket)) unlinkSync(socket)
  const server = Bun.serve({
    unix: socket,
    maxRequestBodySize: 256 * 1024,
    async fetch(req, server) {
      server.timeout(req, 0)
      try {
        if (req.method === "GET") {
          const path = new URL(req.url).pathname
          if (path === "/contact") await check()
          return new Response(null, { status: stopping || stopped() ? 503 : 204 })
        }
        if (req.method !== "POST") return new Response(null, { status: 405 })
        const command = await req.json()
        if (command.action === "status")
          return Response.json({ result: { ...await service.handle(command), update: updates.status() } })
        if (stopping || stopped())
          return Response.json({ error: "Workflow draining" }, { status: 503 })
        const job = service.handle(command, req.signal)
        jobs.add(job)
        try {
          const result = await job
          if (!stopping && ((command.action === "team" && result.id) ||
              (command.action === "watch" && result.ready))) poll()
          return Response.json({ result })
        } finally {
          jobs.delete(job)
        }
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : "Invalid command" },
          { status: 400 },
        )
      }
    },
  })

  const jobs = new Set<Promise<unknown>>()
  function poll() {
    if (stopped()) return
    const job = engine
      .tick()
      .catch((error) => console.error("ERROR: workflow reconciliation", error))
      .finally(() => {
        service.publish()
        jobs.delete(job)
      })
    jobs.add(job)
  }
  let stopping = false
  poll()
  const interval = setInterval(poll, config.pollSeconds * 1000)
  console.log(`Workflow daemon ready: ${root}`)
  const watch = setInterval(() => {
    if (stopped()) void stop()
  }, 250)
  let checking: Promise<void> | undefined
  function check() {
    if (runtime === root || stopping || stopped()) return
    if (!checking) {
      checking = updates.check()
        .then(next => {
          if (next) void stop(next)
        })
        .catch(error => { updates.failed = String(error) })
        .finally(() => { checking = undefined })
    }
    return checking
  }
  if (process.argv[2] === "contact") void check()

  async function stop(next?: string) {
    if (stopping) return
    stopping = true
    service.inbox.stop()
    clearInterval(interval)
    clearInterval(watch)
    await Promise.allSettled([...jobs, checking])
    if (stopped()) store.db.run("UPDATE teams SET waiter=NULL WHERE outcome IS NULL")
    await server.stop()
    store.db.close()
    if (next && !stopped()) {
      writeFileSync(`${directory}/handover`, next)
      process.exitCode = 75
    }
  }
  process.on("SIGTERM", () => void stop())
  process.on("SIGINT", () => void stop())
}
