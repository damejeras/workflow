import { closeSync, constants, existsSync, realpathSync, openSync, unlinkSync, writeFileSync } from "node:fs"
import { directory, prepareDirectory, root, settings, socket } from "../settings"
import { active, installed, snapshot } from "./versions"

export const log = `${directory}/daemon.log`
const marker = `${directory}/stopped`
export const stopped = () => existsSync(marker)
export const resume = "Workflow stopped. Run ./wf start to resume."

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
    throw new Error("Run ./.workflow/setup with a project first")
  return settings()
}

export const daemon = [process.execPath, `${import.meta.dir}/start.ts`]

export async function launch(foreground = false) {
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
    if (existsSync(active)) path = realpathSync(active)
    else {
      const current = await installed()
      if (current) path = snapshot(current)
    }
    const mode = foreground ? "foreground" : "background"
    const child = Bun.spawn([process.execPath, `${path}/workflow/daemon/supervise.ts`, mode], {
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

async function reachable() {
  if (!existsSync(socket)) return false
  try {
    const response = await fetch("http://localhost/", {
      unix: socket,
      signal: AbortSignal.timeout(250),
    })
    await response.text()
    return response.status === 204 || response.status === 405
  } catch {
    return false
  }
}

export async function connect(context: boolean) {
  if (stopped()) throw new Error(resume)
  if (await reachable()) return true
  if (context && !existsSync(`${directory}/workflow.sqlite`)) return false
  prepareDirectory()
  configure()
  await launch()
  if (context) return false
  const deadline = performance.now() + 10_000
  do {
    if (stopped()) throw new Error(resume)
    if (await reachable()) return true
    await Bun.sleep(50)
  } while (performance.now() < deadline)
  throw new Error(`Workflow daemon unavailable. See ${log}`)
}

export async function control(action: "start" | "stop") {
  prepareDirectory()
  const guard = lock("control", 5)
  if (guard === undefined) throw new Error("Another start or stop is in progress")
  try {
    if (action === "start") {
      configure()
      if (stopped()) unlinkSync(marker)
      await connect(false)
      return
    }
    writeFileSync(marker, "", { mode: 0o600 })
    for (const name of ["launcher", "daemon"]) {
      const fd = lock(name, 20)
      if (fd === undefined)
        throw new Error(`Stop requested; ${name} still draining. Retry ./wf stop. See ${log}`)
      closeSync(fd)
    }
  } finally {
    closeSync(guard)
  }
}
