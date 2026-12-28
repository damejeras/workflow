import { Database } from "bun:sqlite"
import { closeSync, constants, existsSync, realpathSync, openSync, unlinkSync, writeFileSync } from "node:fs"
import { basename } from "node:path"
import { directory, prepareDirectory, root, settings, socket } from "../settings"
import { validate } from "./updates"
import { activate, active, installed, pinned, snapshot } from "./versions"

export const log = `${directory}/daemon.log`
const marker = `${directory}/stopped`
export const stopped = () => existsSync(marker)
export const resume = "Workflow stopped. Run ./bin/wf start to resume."

// flock operates on the shared open file description. The caller owns its
// lifetime even after the flock utility exits.
export function lock(name: string, seconds = 0) {
  const fd = openSync(`${directory}/${name}.lock`, constants.O_RDONLY | constants.O_CREAT, 0o600)
  const result = Bun.spawnSync(["flock", "-w", String(seconds), "0"], { stdin: fd })
  if (result.exitCode === 0) return fd
  closeSync(fd)
  if (result.exitCode !== 1) throw new Error(`Cannot lock ${name}: ${result.stderr}`)
}

export function configure() {
  if (!existsSync(`${root}/worktrees/main/.git`))
    throw new Error("Run ./bin/setup with a project first")
  return settings()
}

export const daemon = [process.execPath, `${import.meta.dir}/start.ts`]

export async function launch(action: string) {
  const foreground = action === "daemon"
  const guard = lock("launcher")
  if (guard === undefined) {
    if (foreground) throw new Error("Workspace launcher already running")
    return
  }
  const env = { ...process.env }
  delete env.OPENCODE_SESSION_ID
  const fd = foreground ? undefined : openSync(log, "a", 0o600)
  try {
    let path = root
    if (pinned()) path = realpathSync(active)
    else {
      const current = await installed()
      if (current) path = snapshot(current)
    }
    const mode = foreground ? "foreground" : "background"
    // These callers don't wait to contact the socket after launching.
    const initial = foreground || action === "context" ? "contact" : ""
    const supervisor = `${path}/src/daemon/supervise.ts`
    const child = Bun.spawn([process.execPath, supervisor, mode, "", initial], {
      cwd: root,
      env,
      detached: !foreground,
      stdin: guard,
      stdout: fd ?? "inherit",
      stderr: fd ?? "inherit",
    })
    if (!foreground) {
      child.unref()
      return
    }
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig))
    if (await child.exited) throw new Error("Daemon stopped unexpectedly")
  } finally {
    closeSync(guard)
    if (fd !== undefined) closeSync(fd)
  }
}

// Only retry contact. Once a command has been sent, a lost reply is ambiguous.
async function contact(context: boolean) {
  if (!existsSync(socket)) return
  try {
    const response = await fetch(context ? "http://localhost/context" : "http://localhost/contact", {
      unix: socket,
      signal: AbortSignal.timeout(context ? 250 : 18_000),
    })
    await response.text()
    return response.status
  } catch {
    // The old socket can disappear before the new daemon is listening.
  }
}

export async function connect(action: string) {
  const context = action === "context"
  if (context && !existsSync(`${directory}/workflow.sqlite`)) return false
  const started = performance.now()
  let draining: number | undefined
  let launched = false
  do {
    if (stopped()) throw new Error(resume)
    const status = await contact(context)
    if (status === 204 || status === 405) return true
    if (status === 503) {
      draining ??= performance.now()
      if (action === "status" && performance.now() - draining > 1000) return true
    } else if (!launched) {
      prepareDirectory()
      configure()
      await launch(action)
      launched = true
    }
    if (context) return false
    await Bun.sleep(50)
  } while (performance.now() - started < 20_000)
  throw new Error(`Workflow draining or unavailable; retry with identical input and the same request ID. See ${log}`)
}

// A failed daemon may never reach /contact. While stopped, preflight the
// repair without opening the real database through the failed runtime's Store.
async function repair() {
  if (!pinned()) return
  const guards: number[] = []
  try {
    for (const name of ["launcher", "daemon"]) {
      const fd = lock(name)
      if (fd === undefined) throw new Error("Wait for ./bin/wf stop to finish")
      guards.push(fd)
    }
    const current = await installed()
    if (!current || current.dirty || basename(realpathSync(active)) === current.version) return
    const db = new Database(`${directory}/workflow.sqlite`, { readonly: true })
    try {
      const path = await validate(current, db)
      const latest = await installed()
      if (!latest || latest.dirty || latest.version !== current.version)
        throw new Error("Workflow checkout changed during validation; retry start")
      activate(path)
    } finally {
      db.close()
    }
  } finally {
    for (const fd of guards.reverse()) closeSync(fd)
  }
}

export async function control(action: "start" | "stop") {
  prepareDirectory()
  const guard = lock("control", 5)
  if (guard === undefined) throw new Error("Another start or stop is in progress")
  try {
    if (action === "start") {
      configure()
      if (stopped()) {
        await repair()
        unlinkSync(marker)
      }
      return
    }
    writeFileSync(marker, "", { mode: 0o600 })
    for (const name of ["launcher", "daemon"]) {
      const fd = lock(name, 20)
      if (fd === undefined)
        throw new Error(`Stop requested; ${name} still draining. Retry ./bin/wf stop. See ${log}`)
      closeSync(fd)
    }
  } finally {
    closeSync(guard)
  }
}
