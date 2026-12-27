import { expect, test } from "bun:test"
import { digest } from "../objectives/evaluate"
import { Store } from "../storage/store"
import { gitProject } from "../delivery/git"
import { existsSync, readFileSync, mkdirSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "wf-"))
  const source = join(import.meta.dir, "../..")
  const env = { ...process.env, OPENCODE_SESSION_ID: "ses_caller", XDG_STATE_HOME: join(root, "state") }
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

  return { root, env, run, state: join(env.XDG_STATE_HOME, "workflow", digest(root).slice(0, 20)) }
}

test("the CLI connects to one local writer; a killed daemon can restart", async () => {
  const { root, env, run } = workspace()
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

test("only start clears a persistent stop", () => {
  const { root, run, state } = workspace()
  try {
    expect(run("./wf", "help").exitCode).toBe(0)
    expect(run("./wf", "context", "--session", "ses_unknown").stdout.toString()).toBe("")
    expect(existsSync(state)).toBe(false)
    expect(run("./wf", "stop").exitCode).toBe(0)
    expect(run("./wf", "list").stderr.toString()).toContain("./wf start")
    expect(run("./wf", "start").exitCode).toBe(0)
    expect(run("./wf", "stop").exitCode).toBe(0)
    expect(JSON.parse(run("./wf", "status").stdout.toString()).state).toBe("stopped")
    expect(run("./wf", "context", "--session", "ses_unknown").stdout.toString()).toBe("")
    expect(run("./wf", "daemon").exitCode).not.toBe(0)
    expect(run("./wf", "list").stderr.toString()).toContain("./wf start")
    expect(run("./wf", "start").exitCode).toBe(0)
    expect(JSON.parse(run("./wf", "list").stdout.toString()).objectives).toEqual([])
  } finally {
    run("./wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("concurrent first use detaches one writer without retaining client pipes or identity", async () => {
  const { root, env, run } = workspace()
  try {
    const results = await Promise.all(Array.from({ length: 8 }, async () => {
      const client = Bun.spawn(["./wf", "status"], { cwd: root, env, stdout: "pipe" })
      const [code, output] = await Promise.all([client.exited, client.stdout.text()])
      expect(code).toBe(0)
      return JSON.parse(output)
    }))
    const { pid, log } = results[0]
    expect(new Set(results.map(r => r.pid)).size).toBe(1)
    expect(readFileSync(`/proc/${pid}/environ`, "utf8")).not.toContain("OPENCODE_SESSION_ID=")
    expect(JSON.parse(run("./wf", "status").stdout.toString()).pid).toBe(pid)
    expect(readFileSync(log, "utf8").match(/Workflow daemon ready/g)).toHaveLength(1)
  } finally {
    run("./wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("root context starts recovery; a crash after merge closes once without another caller", async () => {
  const { root, env, run, state } = workspace()
  const main = join(root, "worktrees/main")
  function git(cwd: string, ...args: string[]) {
    const result = run("git", "-C", cwd, ...args)
    if (result.exitCode) throw new Error(result.stderr.toString())
    return result.stdout.toString().trim()
  }
  mkdirSync(state, { recursive: true })
  const store = new Store(join(state, "workflow.sqlite"))
  try {
    git(main, "config", "user.name", "Test")
    git(main, "config", "user.email", "test@example.org")
    git(main, "commit", "-qm", "base", "--allow-empty")
    const base = git(main, "rev-parse", "HEAD")
    const name = "001-change"
    const worker = await gitProject(root).prepare(name, base)
    writeFileSync(join(worker, "result"), "done")
    git(worker, "add", "result")
    git(worker, "commit", "-qm", "deliver")
    const commit = git(worker, "rev-parse", "HEAD")
    store.create({
      name, title: "change", contract: "deliver", revision: 1, origin: "ses_owner",
      worker: "ses_worker", reviewer: "ses_reviewer", workerModel: "a/gpt", reviewerModel: "b/opus",
      phase: "landing", dependsOn: [], base, checkoutBase: base, commissioned: true,
      assessment: { commit, base, evidence: "verified", account: "changed" },
      round: "work_1", instruction: "", updated: store.now(), attempts: 0, nudges: 0, reconciliations: 0,
    })

    writeFileSync(join(root, "hooks.ts"), `
      import { appendFileSync } from "node:fs"
      export default { integrated(event) { appendFileSync("events", event.commit + "\\n") } }
    `)

    // Kill only the disposable daemon, after Git's effect and before its caller can record it.
    writeFileSync(join(root, "git"), `#!/usr/bin/env bash
case " $* " in
  *" merge --ff-only "*)
    "$REAL_GIT" "$@" || exit 1
    grep -Fq "$TRIAL/workflow/daemon/start.ts" "/proc/$PPID/cmdline" || exit 2
    echo "$PPID" >> "$TRIAL/merges"
    kill -KILL "$PPID";;
  *) exec "$REAL_GIT" "$@";;
esac
`, { mode: 0o700 })
    const hook = Bun.spawn(["bun", "-e", `
      import { register } from "./workflow/opencode/server"
      const location = { directory: process.cwd() }
      const system = []
      await register({ location, session: {
        get: async ({sessionID}) => ({ id: sessionID, location, time: {} }),
        hook: async (_, callback) => callback({ sessionID: "ses_unknown", system })
      }})
      console.log(JSON.stringify(system))
    `], {
      cwd: root, stdout: "pipe", timeout: 3000,
      env: { ...env, TRIAL: root, REAL_GIT: Bun.which("git")!, PATH: `${root}:${env.PATH}` },
    })
    expect(await hook.exited).toBe(0)
    expect(await hook.stdout.text()).toBe("[]\n")
    const deadline = performance.now() + 10000
    while (!store.accounts().length && !store.get(1)?.intervention && performance.now() < deadline)
      await Bun.sleep(50)
    expect(store.accounts()).toHaveLength(1)
    expect(store.list()).toEqual([])
    expect(run("./wf", "stop").exitCode).toBe(0)
    expect(readFileSync(join(root, "events"), "utf8")).toBe(commit + "\n")
    expect(git(main, "rev-parse", "HEAD")).toBe(commit)
    expect(readFileSync(join(root, "merges"), "utf8").trim().split("\n")).toHaveLength(1)
    expect(readFileSync(join(state, "daemon.log"), "utf8")).toContain("SIGKILL")
  } finally {
    store.db.close()
    run("./wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)
