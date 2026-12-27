import { existsSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { daemon, stopped } from "./control"
import { directory } from "../settings"
import { active, installed, running, runtime } from "./versions"

process.umask(0o077)
const mode = process.argv[2]
if (mode === "validate") {
  await import("./start")
} else {
  await supervise()
}

// stdin holds the launcher flock across exec, never passed on to the daemon.
function replace(path: string, rejected?: string) {
  const script = join(path, "workflow/daemon/supervise.ts")
  process.execve(process.execPath, [process.execPath, script, mode, rejected ?? ""], process.env)
}

async function supervise() {
  const previous = !process.argv[3] && existsSync(active) ? realpathSync(active) : undefined
  // Only the launch represents CLI contact. Crash retries stay pinned.
  let contact = process.argv[4] ?? ""
  let failures = 0
  let delay = 250
  let quitting = false
  while (!stopped() && !quitting) {
    const started = performance.now()
    const child = Bun.spawn([...daemon, process.argv[3] ?? "", contact], {
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    })
    contact = ""
    const stop = () => {
      quitting = true
      child.kill("SIGTERM")
    }
    process.on("SIGTERM", stop)
    process.on("SIGINT", stop)
    const code = await child.exited
    process.off("SIGTERM", stop)
    process.off("SIGINT", stop)
    if (stopped() || quitting) break
    if (code === 75) {
      try {
        const next = readFileSync(join(directory, "handover"), "utf8")
        const current = await installed()
        if (current && !current.dirty && current.version === next && !stopped())
          replace(join(directory, next))
      } catch (error) {
        console.error("Workflow handover deferred", error)
      }
      continue
    }
    if (performance.now() - started > 60_000) {
      failures = 0
      delay = 250
    } else failures++
    if (previous && previous !== runtime && (realpathSync(active) === previous || failures >= 3))
      replace(previous, running)
    if (code === 78) process.exit(code)
    if (mode === "foreground") process.exit(code)
    console.error(`${new Date().toISOString()} daemon exited (${child.signalCode ?? code}); retry in ${delay}ms`)
    const retry = performance.now() + delay
    while (!stopped() && performance.now() < retry) await Bun.sleep(100)
    delay = Math.min(8000, delay * 2)
  }
}
