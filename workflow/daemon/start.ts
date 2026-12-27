import { existsSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { Store } from "../storage/store"
import { gitProject } from "../delivery/git"
import { openCode } from "../opencode/client"
import { Coordinator } from "./reconcile"
import { Service } from "./service"
import { root, directory, socket } from "../settings"
import { configure, lock, resume, stopped } from "./control"
import { active, runtime, running } from "./versions"
import { Updates } from "./updates"

process.umask(0o077)
const config = configure()
if (process.argv[2] === "validate") {
  const store = new Store(process.argv[3])
  store.list()
  store.hold()
  store.db.close()
  const cli = Bun.spawnSync([`${runtime}/wf`, "help"], { stdout: "pipe", stderr: "inherit", timeout: 5000 })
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
  const engine = new Coordinator(root, store, config, gitProject(root, owner), openCode, stopped)
  const service = new Service(engine)
  const updates = new Updates(store, process.argv[2])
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
        const command = await req.json()
        if (command.action === "status")
          return Response.json({ result: { ...await service.handle(command), update: updates.status() } })
        if (stopping || stopped())
          return Response.json({ error: "Workflow draining; retry the same request" }, { status: 503 })
        const job = service.handle(command)
        jobs.add(job)
        try {
          return Response.json({ result: await job })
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
  if (runtime !== root) {
    const link = `${active}.${process.pid}`
    symlinkSync(runtime, link)
    renameSync(link, active)
  }
  poll()
  const interval = setInterval(poll, config.pollSeconds * 1000)
  console.log(`Workflow daemon ready: ${root}`)
  const watch = setInterval(() => {
    if (stopped()) void stop()
  }, 250)
  let timer: ReturnType<typeof setTimeout>
  async function check() {
    try {
      const next = await updates.check()
      if (next) return stop(next)
    } catch (error) {
      updates.failed = String(error)
    }
    if (!stopping) timer = setTimeout(check, 2000)
  }
  if (runtime !== root) void check()

  async function stop(next?: string) {
    if (stopping) return
    stopping = true
    clearInterval(interval)
    clearInterval(watch)
    clearTimeout(timer)
    await Promise.allSettled(jobs)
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
