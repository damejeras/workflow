import { expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("the CLI connects to one local writer; a killed daemon can restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "wf-"))
  const source = join(import.meta.dir, "../..")
  const env = { ...process.env, XDG_STATE_HOME: join(root, "state") }
  for (const name of [
    "wf",
    "workflow",
    ".workflow/hooks",
    ".workflow/setup",
    ".workflow/templates",
    "agents",
  ])
    cpSync(join(source, name), join(root, name), { recursive: true })
  const run = (...args: string[]) => Bun.spawnSync(args, { cwd: root, env, timeout: 3000 })
  expect(run("git", "init", "-q", "worktrees/main").exitCode).toBe(0)
  writeFileSync(
    join(root, ".workflow/local.json"),
    JSON.stringify({ check: ["git", "diff", "--exit-code"] }),
  )

  const start = () => Bun.spawn(["./wf", "daemon"], { cwd: root, env, stdout: "pipe", stderr: "pipe" })
  let daemon = start()
  async function ready() {
    const reader = daemon.stdout.getReader()
    const { value } = await reader.read()
    reader.releaseLock()
    expect(new TextDecoder().decode(value)).toContain("Workflow daemon ready")
  }
  try {
    await ready()
    expect(run("./wf", "daemon").exitCode).not.toBe(0)
    expect(JSON.parse(run("./wf", "status").stdout.toString()).workspace).toBe(root)
    expect(run("./wf", "context", "--session", "ses_unknown").stdout.toString()).toBe("")
    // Kill the actual daemon, not just its CLI parent.
    const child = run("ps", "-o", "pid=", "--ppid", String(daemon.pid))
    const pid = Number(child.stdout.toString().trim())
    expect(pid).toBeGreaterThan(1)
    process.kill(pid, "SIGKILL")
    await daemon.exited
    daemon = start()
    await ready()
    expect(JSON.parse(run("./wf", "list").stdout.toString()).objectives).toEqual([])
  } finally {
    daemon.kill("SIGTERM")
    await daemon.exited
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)
