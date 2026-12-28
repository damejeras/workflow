import { readFileSync } from "node:fs"
import { join } from "node:path"
import { daemon, stopped } from "./control"
import { directory } from "../settings"
import { activate, installed, running, runtime } from "./versions"

process.umask(0o077)
const mode = process.argv[2]
if (mode === "validate") {
  await import("./start")
} else {
  await supervise()
}

// stdin holds the launcher flock across exec, never passed on to the daemon.
function replace(path: string) {
  const script = join(path, "src/daemon/supervise.ts")
  process.execve(process.execPath, [process.execPath, script, mode], process.env)
  throw new Error("Cannot execute activated workflow launcher")
}

async function supervise() {
  // A launcher from before forward-only updates execs us before moving current.
  activate(runtime)
  // Only the launch represents CLI contact. Crash retries stay pinned.
  let contact = process.argv[4] ?? ""
  let delay = 250
  let quitting = false
  while (!stopped() && !quitting) {
    const started = performance.now()
    const child = Bun.spawn([...daemon, contact], {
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
      let path: string
      try {
        const next = readFileSync(join(directory, "handover"), "utf8")
        const current = await installed()
        if (!current || current.dirty || current.version !== next || next === running || stopped()) continue
        path = join(directory, next)
      } catch (error) {
        console.error("Workflow handover deferred", error)
        continue
      }
      activate(path)
      replace(path)
    }
    if (performance.now() - started > 60_000) delay = 250
    console.error(`${new Date().toISOString()} workflow ${running} daemon exited (${child.signalCode ?? code})`)
    if (code === 78) process.exit(code)
    if (mode === "foreground") process.exit(code)
    console.error(`Retrying in ${delay}ms; run ./bin/wf stop before installing a corrected version`)
    const retry = performance.now() + delay
    while (!stopped() && performance.now() < retry) await Bun.sleep(100)
    delay = Math.min(8000, delay * 2)
  }
}
