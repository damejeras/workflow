import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { digest } from "../objectives/evaluate"
import { Store } from "../storage/store"
import { gitProject } from "../delivery/git"
import { appendFileSync, realpathSync, existsSync, readFileSync, unlinkSync, mkdirSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

function rootLookup(root: string) {
  return `
    if (process.argv.slice(2).join(" ") === "api get /api/session/ses_caller") {
      const session = { id: "ses_caller", location: { directory: ${JSON.stringify(root)} }, time: { updated: 1 } }
      console.log(JSON.stringify({ data: session }))
      process.exit(0)
    }
  `
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "wf-"))
  const source = join(import.meta.dir, "../..")
  const home = join(process.env.WF_TEST_TMP || tmpdir(), basename(root), "state")
  const env = { ...process.env, PATH: process.env.PATH, OPENCODE_SESSION_ID: "ses_caller", XDG_STATE_HOME: home }
  for (const name of ["bin", "src"])
    cpSync(join(source, name), join(root, name), { recursive: true })
  function provider(extra = "") {
    env.PATH = `${root}:${process.env.PATH}`
    writeFileSync(join(root, "opencode"), `#!/usr/bin/env bun
      ${rootLookup(root)}
      ${extra}
      process.exit(1)
    `, { mode: 0o755 })
  }
  const run = (...args: string[]) => Bun.spawnSync(args, { cwd: root, env, timeout: 3000 })
  expect(run("git", "init", "-q", "repositories/shop/main").exitCode).toBe(0)
  mkdirSync(join(root, "config"))

  function git(...args: string[]) {
    const cmd = run("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", ...args)
    if (cmd.exitCode) throw new Error(cmd.stderr.toString())
  }
  function commit() {
    git("init", "-q")
    git("add", "bin", "src")
    git("commit", "-qm", "workflow")
  }
  function status() {
    const result = run("./bin/wf", "status", "--json")
    if (result.exitCode) throw new Error(result.stderr.toString())
    return JSON.parse(result.stdout.toString())
  }

  return { root, env, run, git, commit, status, provider, state: join(env.XDG_STATE_HOME, "workflow", digest(root).slice(0, 20)) }
}

test("CLI separates workflow records from multiline data", () => {
  const { root, run, state, env, provider } = workspace()
  provider()
  const wf = (...args: string[]) => {
    const result = run("./bin/wf", ...args)
    if (result.exitCode) throw new Error(result.stderr.toString())
    return result.stdout.toString()
  }
  try {
    mkdirSync(state, { recursive: true })
    const store = new Store(join(state, "workflow.sqlite"))
    const account = `Completed\n#42 active: ${"detail ".repeat(200)}end`
    store.db.run("INSERT INTO accounts VALUES (42,?)", [account])
    store.db.run("INSERT INTO cleanup VALUES ('old','/shop/main','base','locked')")
    writeFileSync(join(root, "objectives"), "cannot publish")
    store.db.close()

    const hold = ["hold", "--reason", "review\npending", "--request", "once"]
    const first = wf(...hold)
    const retry = JSON.parse(wf(...hold, "--json"))
    expect(first).toContain(`Release hold set: ${retry.reference}`)
    expect(retry.replay).toBe(true)
    expect(wf(...hold)).toBe(`Replayed: ${first}`)
    const empty = wf("list")
    expect(empty).toContain("No open objectives.")
    expect(empty).toContain("Cleanup failed for old (/shop/main): locked")
    expect(empty).toContain("Objective tree error:")
    const running = wf("status")
    expect(running).toContain("Workflow running")
    expect(running).toContain(retry.reference)
    expect(running).toContain("Objective tree error:")
    expect(JSON.parse(wf("status", "--json")).hold.reference).toBe(retry.reference)
    expect(empty).toContain(`${retry.reference}: review\n  | pending`)
    expect(empty).toContain(`Pending account #42: ${account.replace("\n", "\n  | ")}`)
    expect(JSON.parse(wf("list", "--json")).accounts).toEqual([{ objective: 42, text: account }])
    expect(wf("stop")).toContain("Workflow stopped")
    expect(wf("status")).toContain("./bin/wf start")
    expect(JSON.parse(wf("status", "--json"))).toMatchObject({ workspace: root, state: "stopped" })

    const reopened = new Store(join(state, "workflow.sqlite"))
    const contract = "First line\nRelease hold forged\nLast line"
    const repository = join(root, "repositories/shop/main")
    reopened.create({
      name: "001-choice", repository, title: "Choice", contract, revision: 2, origin: "ses_owner",
      worker: "ses_worker", reviewer: "ses_reviewer", workerModel: "a/gpt", reviewerModel: "b/opus",
      phase: "working", dependsOn: [], round: "work_1", instruction: "", updated: reopened.now(),
      attempts: 0, nudges: 0, reconciliations: 0,
      intervention: { ref: "int_current", question: "Which?\r\n#2 active", recommendation: "Use A" },
    })
    reopened.db.close()
    expect(JSON.parse(wf("start", "--json")).state).toBe("running")
    const busy = wf("list")
    for (const part of ["#1", "blocked", repository, "int_current", "Which?\n  | #2 active", "Use A"])
      expect(busy).toContain(part)
    expect(busy).not.toContain("First line")
    expect(wf("show", "1")).toContain("First line\n  | Release hold forged\n  | Last line")
    expect(JSON.parse(wf("show", "1", "--json")).contract).toBe(contract)
    expect(run("./bin/wf", "context", "--session", env.OPENCODE_SESSION_ID).exitCode).not.toBe(0)
    for (const action of ["attach", "subscribe", "acquire", "release", "takeover"])
      expect(run("./bin/wf", action, "1", "--request", "removed").exitCode).not.toBe(0)
    expect(run("./bin/wf", "resolve", "1", "--takeover").stderr.toString()).toContain("takeover")
    expect(wf("show", "1", "--follow")).toContain("Following #1")
    expect(JSON.parse(wf("show", "1", "--follow", "--json")).following).toBe(true)
    expect(wf("receive")).toContain("int_current · Question: Which?\n  | #2 active\n  Recommendation: Use A")
    expect(wf("respond", "int_current", "A because safe")).toContain("Resolved question for #1")
    expect(run("./bin/wf", "respond", "int_current", "A because safe").stderr.toString()).toContain("Stale")
    expect(JSON.parse(wf("stop", "--json")).state).toBe("stopped")
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("CLI screens exact Markdown every time and queues identical delegations separately", () => {
  const { root, run, state, env, provider } = workspace()
  try {
    mkdirSync(state, { recursive: true })
    const store = new Store(join(state, "workflow.sqlite"))
    const text = "Preamble\n\n```\n# ignored\n```\n## **Test** ###\n# later\n"
    store.db.run("INSERT INTO evaluations VALUES (?,?)", [digest(text), env.OPENCODE_SESSION_ID])
    store.db.close()
    writeFileSync(join(root, "config/workflow.json"), JSON.stringify({ jevThreshold: 0.9 }))
    provider(`
      const [, , api, operation, flag, payload] = process.argv
      if (api !== "api" || operation !== "experimental.generate.decisions" || flag !== "--data") process.exit(1)
      const {input, questions} = JSON.parse(payload)
      if (input[0].text !== ${JSON.stringify(text)}) process.exit(1)
      const answers = questions.map(({ name, type }, i) => ({
        name, type, probability: i < 3 ? 1 : name === "conflict" ? 0.15 : 0
      }))
      console.log(JSON.stringify({data: {answers}}))
      process.exit(0)
    `)
    const create = (...flags: string[]) => Bun.spawnSync(["./bin/wf", "delegate", "shop", ...flags], {
      cwd: root, env, stdin: Buffer.from(text), timeout: 5000,
    })
    expect(create("--authorized", "x").exitCode).not.toBe(0)
    expect(create("--request", "x").exitCode).not.toBe(0)
    const rejected = create()
    expect(rejected.exitCode).not.toBe(0)
    expect(rejected.stdout.toString()).toBe("")
    expect(rejected.stderr.toString()).toBe("Requirements may conflict.\n")
    expect(JSON.parse(run("./bin/wf", "list", "--json").stdout.toString()).objectives).toEqual([])
    expect(create("--json").stderr.toString()).toBe("Requirements may conflict.\n")
    const forced = create("--force", "--json")
    expect(forced.stderr.toString()).toBe("")
    expect(JSON.parse(forced.stdout.toString())).toEqual({
      id: 1, name: "001-test", repository: join(root, "repositories/shop/main"),
      worker: expect.any(String), reviewer: expect.any(String), state: "queued",
    })
    expect(JSON.parse(create("--force", "--json").stdout.toString()).id).toBe(2)
    provider()
    expect(create("--force").stderr.toString()).toContain("unavailable")
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)
test("the CLI connects to one local writer; a killed daemon can restart", async () => {
  const { root, env, run } = workspace()
  const start = () => Bun.spawn(["./bin/wf", "daemon"], { cwd: root, env, stdout: "pipe", stderr: "pipe" })
  let daemon = start()
  async function ready() {
    const reader = daemon.stdout.getReader()
    const { value } = await reader.read()
    reader.releaseLock()
    expect(new TextDecoder().decode(value)).toContain("Workflow daemon ready")
  }
  try {
    await ready()
    expect(run("./bin/wf", "daemon").exitCode).not.toBe(0)
    expect(JSON.parse(run("./bin/wf", "status", "--json").stdout.toString()).workspace).toBe(root)
    // Kill the actual daemon, not just its CLI parent.
    const { pid } = JSON.parse(run("./bin/wf", "status", "--json").stdout.toString())
    expect(pid).toBeGreaterThan(1)
    process.kill(pid, "SIGKILL")
    await daemon.exited
    daemon = start()
    await ready()
    expect(JSON.parse(run("./bin/wf", "list", "--json").stdout.toString()).objectives).toEqual([])
  } finally {
    daemon.kill("SIGTERM")
    await daemon.exited
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("only start clears a persistent stop", () => {
  const { root, run, state } = workspace()
  try {
    expect(run("./bin/wf", "help").exitCode).toBe(0)
    expect(existsSync(state)).toBe(false)
    expect(run("./bin/wf", "stop").exitCode).toBe(0)
    expect(run("./bin/wf", "list").stderr.toString()).toContain("./bin/wf start")
    expect(run("./bin/wf", "start").exitCode).toBe(0)
    expect(run("./bin/wf", "stop").exitCode).toBe(0)
    expect(JSON.parse(run("./bin/wf", "status", "--json").stdout.toString()).state).toBe("stopped")
    expect(run("./bin/wf", "daemon").exitCode).not.toBe(0)
    expect(run("./bin/wf", "list", "--json").stderr.toString()).toContain("./bin/wf start")
    expect(run("./bin/wf", "start").exitCode).toBe(0)
    expect(JSON.parse(run("./bin/wf", "list", "--json").stdout.toString()).objectives).toEqual([])
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("concurrent first use detaches one writer without retaining client pipes or identity", async () => {
  const { root, env, run } = workspace()
  try {
    const results = await Promise.all(Array.from({ length: 8 }, async () => {
      const client = Bun.spawn(["./bin/wf", "status", "--json"], { cwd: root, env, stdout: "pipe" })
      const [code, output] = await Promise.all([client.exited, client.stdout.text()])
      expect(code).toBe(0)
      return JSON.parse(output)
    }))
    const { pid, log } = results[0]
    expect(new Set(results.map(r => r.pid)).size).toBe(1)
    expect(readFileSync(`/proc/${pid}/environ`, "utf8")).not.toContain("OPENCODE_SESSION_ID=")
    expect(JSON.parse(run("./bin/wf", "status", "--json").stdout.toString()).pid).toBe(pid)
    expect(readFileSync(log, "utf8").match(/Workflow daemon ready/g)).toHaveLength(1)
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("CLI contact starts recovery; a crash after merge closes once without another caller", async () => {
  const { root, env, run, state, commit: install, status } = workspace()
  install()
  const gate = Promise.withResolvers<void>()
  const hookServer = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch() {
    await gate.promise
    return new Response()
  } })
  const main = join(root, "repositories/shop/main")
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
    const worker = await gitProject(root, main).prepare(name, base)
    writeFileSync(join(worker, "result"), "done")
    git(worker, "add", "result")
    git(worker, "commit", "-qm", "deliver")
    const commit = git(worker, "rev-parse", "HEAD")
    store.create({
      name, repository: main, title: "change", contract: "deliver", revision: 1, origin: "ses_owner",
      worker: "ses_worker", reviewer: "ses_reviewer", workerModel: "a/gpt", reviewerModel: "b/opus",
      phase: "landing", dependsOn: [], base, checkoutBase: base, commissioned: true,
      assessment: { commit, base, evidence: "verified", account: "changed" },
      round: "work_1", instruction: "", updated: store.now(), attempts: 0, nudges: 0, reconciliations: 0,
    })

    writeFileSync(join(root, "config/hooks.ts"), `
      import { appendFileSync } from "node:fs"
      export default { async integrated(event) {
        appendFileSync("events", event.commit + "\\n")
        await fetch("${hookServer.url}")
        appendFileSync("events", "finished\\n")
      } }
    `)

    // Kill only the disposable daemon, after Git's effect and before its caller can record it.
    writeFileSync(join(root, "git"), `#!/usr/bin/env bash
case " $* " in
  *" merge --ff-only "*)
    "$REAL_GIT" "$@" || exit 1
    grep -Fq "$TRIAL/state/workflow/" "/proc/$PPID/cmdline" || exit 2
    echo "$PPID" >> "$TRIAL/merges"
    kill -KILL "$PPID";;
  *) exec "$REAL_GIT" "$@";;
esac
`, { mode: 0o700 })
    const contact = Bun.spawn(["./bin/wf", "status"], {
      cwd: root, stdout: "pipe", timeout: 5000,
      env: { ...env, TRIAL: root, REAL_GIT: Bun.which("git")!, PATH: `${root}:${env.PATH}` },
    })
    await contact.exited
    const deadline = performance.now() + 10000
    while (!store.accounts().length && !store.get(1)?.intervention && performance.now() < deadline)
      await Bun.sleep(50)
    expect(store.accounts()).toHaveLength(1)
    expect(store.list()).toEqual([])
    await until(() => existsSync(join(root, "events")))
    const initial = status()
    appendFileSync(join(root, "src/daemon/supervise.ts"), "\n// launcher update\n")
    install()
    const list = Bun.spawn(["./bin/wf", "list", "--json"], { cwd: root, env, stdout: "pipe" })
    const draining = status()
    expect(draining.update.pending).toBe("draining")
    expect(draining.pid).toBe(initial.pid)
    gate.resolve()
    expect(await list.exited).toBe(0)
    expect(JSON.parse(await list.stdout.text()).accounts).toHaveLength(1)
    await until(() => readFileSync(initial.log, "utf8").match(/Workflow daemon ready/g)?.length === 3)
    const after = status()
    expect(after.pid).not.toBe(initial.pid)
    expect(after.update.running).not.toBe(initial.update.running)
    const launcher = run("ps", "-o", "ppid=", "-p", String(after.pid)).stdout.toString().trim()
    expect(readFileSync(`/proc/${launcher}/cmdline`, "utf8")).toContain(after.update.running)
    expect(store.accounts()).toHaveLength(1)
    expect(run("./bin/wf", "stop").exitCode).toBe(0)
    expect(readFileSync(join(root, "events"), "utf8")).toBe(commit + "\nfinished\n")
    expect(git(main, "rev-parse", "HEAD")).toBe(commit)
    expect(readFileSync(join(root, "merges"), "utf8").trim().split("\n")).toHaveLength(1)
    expect(readFileSync(join(state, "daemon.log"), "utf8")).toContain("SIGKILL")
  } finally {
    gate.resolve()
    hookServer.stop(true)
    store.db.close()
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

async function until(done: () => boolean) {
  const deadline = performance.now() + 8000
  while (!done()) {
    if (performance.now() > deadline) throw new Error("Expected workspace transition")
    await Bun.sleep(100)
  }
}

test("only clean, committed, compatible workspace versions replace the running pair", async () => {
  const { root, run, git, commit, status, state } = workspace()
  const file = (name: string) => join(root, "src", name)
  try {
    commit()
    const before = status()
    const original = before.update.running
    git("-C", "repositories/shop/main", "commit", "-qm", "project", "--allow-empty")
    appendFileSync(file("daemon/supervise.ts"), "\n// new launcher\n")
    git("add", "src/daemon/supervise.ts")
    await until(() => status().update.pending === "dirty")
    expect(status().update.available).toBe(original)
    writeFileSync(file("extra.ts"), "untracked")
    git("commit", "-qm", "launcher")
    await until(() => status().update.available !== original)
    expect(status().update.pending).toBe("dirty")
    expect(status().pid).toBe(before.pid)

    appendFileSync(file("settings.ts"), "\nthrow new Error('broken update')\n")
    unlinkSync(file("extra.ts"))
    commit()
    await until(() => !!status().update.failed)
    const broken = status()
    expect(broken.pid).toBe(before.pid)
    git("restore", "--source=HEAD~", "src/settings.ts")
    appendFileSync(file("storage/schema.sql"), "\nPRAGMA user_version=9;\n")
    commit()
    await until(() => {
      const { update } = status()
      return update.available !== broken.update.available && !!update.failed
    })
    expect(status().pid).toBe(before.pid)
    expect(JSON.parse(run("./bin/wf", "list", "--json").stdout.toString()).objectives).toEqual([])

    process.kill(before.pid, "SIGKILL")
    await until(() => readFileSync(before.log, "utf8").match(/Workflow daemon ready/g)?.length === 2)
    expect(status().update.running).toBe(original)
    expect(run("./bin/wf", "stop").exitCode).toBe(0)
    git("restore", "--source=HEAD~", "src/storage/schema.sql")
    commit()
    expect(status().state).toBe("stopped")
    expect(existsSync(join(state, "stopped"))).toBe(true)
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 30000)

test("idle changes wait for contact; one list and concurrent commands reach the new service", async () => {
  const { root, env, run, commit, status, state, provider } = workspace()
  const trace = join(root, "discovery")
  const service = join(root, "src/daemon/service.ts")
  try {
    writeFileSync(join(root, "git"), `#!/bin/sh
case " $* " in
  *" ls-tree "*|*" status "*) echo "$*" >> discovery;;
esac
exec "${Bun.which("git")}" "$@"
`, { mode: 0o700 })
    provider()
    commit()
    const before = status()
    const starts = () => readFileSync(before.log, "utf8").match(/Workflow daemon ready/g)?.length
    expect(readFileSync(trace, "utf8")).toContain("ls-tree")
    appendFileSync(service, `
      const handle = Service.prototype.handle
      Service.prototype.handle = async function(command) {
        return { ...await handle.call(this, command), servedBy: process.pid }
      }
    `)
    commit()
    writeFileSync(trace, "")
    const probe = await fetch("http://localhost/", { unix: join(state, "daemon.sock") })
    expect(probe.status).toBe(204)
    const deadline = performance.now() + 2500
    while (performance.now() < deadline && !readFileSync(trace, "utf8")) await Bun.sleep(100)
    expect(run("./bin/wf", "help").exitCode).toBe(0)
    expect(readFileSync(trace, "utf8")).toBe("")
    expect(starts()).toBe(1)
    const list = JSON.parse(run("./bin/wf", "list", "--json").stdout.toString())
    expect(list.objectives).toEqual([])
    expect(list.servedBy).not.toBe(before.pid)
    expect(list.servedBy).toBe(status().pid)

    appendFileSync(service, "\n// next version\n")
    commit()
    const commands = [
      ["hold", "--reason", "trial", "--file", "-", "--request", "once"],
      ["list"], ["status"], ["list"], ["list"],
    ]
    const results = await Promise.all(commands.map(async args => {
      const client = Bun.spawn(["./bin/wf", ...args, "--json"], {
        cwd: root, env, stdin: Buffer.from("trial input"), stdout: "pipe",
      })
      expect(await client.exited).toBe(0)
      return JSON.parse(await client.stdout.text())
    }))
    const after = status()
    expect(after.pid).not.toBe(list.servedBy)
    expect(results.map(r => r.servedBy)).toEqual(commands.map(() => after.pid))
    expect(results[0].reference).toBe(after.hold.reference)
    expect(results[0].replay).toBeUndefined()
    writeFileSync(join(root, "input"), "trial input")
    const retry = run("./bin/wf", "hold", "--reason", "trial", "--file", "input", "--request", "once", "--json")
    expect(JSON.parse(retry.stdout.toString()).replay).toBe(true)
    expect(starts()).toBe(3)
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

test("CLI contact initiates adoption and start resumes with the installed version", async () => {
  const { root, run, commit, status, state } = workspace()
  const file = join(root, "src/daemon/start.ts")
  const current = () => realpathSync(join(state, "current"))
  try {
    commit()
    const before = status()
    const first = current()
    appendFileSync(file, "\n// installed while running\n")
    commit()
    process.kill(before.pid, "SIGKILL")
    await until(() => readFileSync(before.log, "utf8").match(/Workflow daemon ready/g)?.length === 2)
    expect(current()).toBe(first)
    expect(run("./bin/wf", "status").exitCode).toBe(0)
    await until(() => current() !== first)
    const second = current()
    appendFileSync(file, "\n// installed before stop\n")
    commit()
    expect(run("./bin/wf", "stop").exitCode).toBe(0)
    expect(run("./bin/wf", "status").exitCode).toBe(0)
    expect(status().state).toBe("stopped")
    expect(current()).toBe(second)
    expect(run("./bin/wf", "start").exitCode).toBe(0)
    expect(current()).not.toBe(second)
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

for (const stage of ["before", "after"]) {
  test(`takeover survives repeated crashes ${stage} readiness and offline repair`, async () => {
    const { root, env, run, git, commit, status, state } = workspace()
    const file = join(root, "src/daemon/start.ts")
    const cli = join(root, "src/cli.ts")
    const source = readFileSync(file, "utf8")
    const originalCLI = readFileSync(cli, "utf8")
    const trace = join(root, "starts")
    const record = (version: string) =>
      `require("node:fs").appendFileSync(${JSON.stringify(trace)}, "${version}\\n")\n`
    const starts = () => readFileSync(trace, "utf8").trim().split("\n")
    const current = () => realpathSync(join(state, "current"))
    try {
      writeFileSync(file, record("A") + source)
      appendFileSync(cli, record("A CLI"))
      commit()
      const a = status()
      const first = current()
      const crash = `\nif (process.argv[2] !== "validate") { ${record("B")}process.exit(1) }\n`
      writeFileSync(file, stage === "before" ? crash + source : source + crash)
      writeFileSync(cli, originalCLI)
      commit()
      const contact = Bun.spawn(["./bin/wf", "status"], { cwd: root, env, timeout: 3000, stderr: "ignore" })
      await until(() => starts().filter(name => name === "B").length >= 4)
      await contact.exited
      const second = current()
      expect(second).not.toBe(first)
      expect(readFileSync(a.log, "utf8")).toContain(`${basename(second)} daemon exited (1)`)
      expect(run("./bin/wf", "stop").exitCode).toBe(0)
      const count = starts().length
      expect(status().state).toBe("stopped")
      const restart = Bun.spawn(["./bin/wf", "start"], { cwd: root, env, stderr: "pipe" })
      await until(() => starts().length > count)
      expect(current()).toBe(second)
      expect(run("./bin/wf", "stop").exitCode).toBe(0)

      await restart.exited
      git("restore", "--source=HEAD~", "src")
      commit()
      expect(run("./bin/wf", "start").stderr.toString()).toContain("retired")
      expect(status().state).toBe("stopped")
      expect(current()).toBe(second)

      writeFileSync(cli, originalCLI)
      writeFileSync(file, source + "\n// corrected installation\n")
      commit()
      expect(run("./bin/wf", "start").exitCode).toBe(0)
      const c = status()
      expect(c.update.running).toBe(c.update.available)
      expect(current()).not.toBe(second)
      const history = starts()
      expect(history.slice(history.indexOf("B")).every(name => name === "B")).toBe(true)
    } finally {
      run("./bin/wf", "stop")
      rmSync(root, { recursive: true, force: true })
    }
  }, 20000)
}

test("unsupported stored formats are refused without changing existing data", () => {
  const { root } = workspace()
  try {
    const path = join(root, "future.sqlite")
    const db = new Database(path)
    db.exec("CREATE TABLE future(value); INSERT INTO future VALUES(42); PRAGMA user_version=2")
    expect(() => new Store(path)).toThrow("version")
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 2 })
    db.exec("PRAGMA user_version=0")
    expect(() => new Store(path)).toThrow("schema")
    expect(db.query("SELECT * FROM future").get()).toEqual({ value: 42 })
    expect(db.query("SELECT name FROM sqlite_schema").all()).toEqual([{ name: "future" }])
    db.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("incomplete or modified schemas fail closed", () => {
  const root = mkdtempSync(join(tmpdir(), "upgrade-"))
  try {
    const path = join(root, "workflow.sqlite")
    const db = new Database(path)
    db.exec(readFileSync(join(import.meta.dir, "../storage/schema.sql"), "utf8"))
    db.close()
    expect(() => new Store(path)).toThrow("schema")
    const store = new Store(join(root, "modified.sqlite"))
    store.db.exec("ALTER TABLE events ADD COLUMN future")
    store.db.close()
    expect(() => new Store(join(root, "modified.sqlite"))).toThrow("schema")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("receive survives an idle wait, delivers a report and releases on handover and stop", async () => {
  const { root, state, env, run, provider, status, commit } = workspace()
  const delay = process.env.WF_LONG_WAIT ? 85000 : 400
  const receive = () => Bun.spawn(["./bin/wf", "receive", "--json"], {
    cwd: root, env, stdout: "pipe", stderr: "pipe", timeout: delay + 10000,
  })
  try {
    provider()
    commit()
    writeFileSync(join(root, "config/workflow.json"), '{"pollSeconds":86400,"idleSeconds":86400}')
    mkdirSync(state, { recursive: true })
    const store = new Store(join(state, "workflow.sqlite"))
    store.create({
      name: "001-choice", repository: join(root, "repositories/shop/main"), title: "Choice", contract: "# Choice",
      revision: 1, origin: "ses_caller", worker: "ses_worker", reviewer: "ses_reviewer",
      workerModel: "a/gpt", reviewerModel: "b/opus", phase: "working", dependsOn: [], round: "work_1",
      instruction: "", updated: store.now(), attempts: 0, nudges: 0, reconciliations: 0,
    })
    store.subscribe("ses_caller", 1)
    store.db.close()
    const before = status()
    const first = receive()
    await Bun.sleep(delay)
    expect(first.exitCode).toBeNull()
    expect(run("./bin/wf", "receive").stderr.toString()).toContain("already pending")
    const report = Bun.spawnSync(["./bin/wf", "report", "1", "--request", "q", "--round", "work_1",
      "--question", "Which?", "--recommendation", "A"], { cwd: root, env: { ...env, OPENCODE_SESSION_ID: "ses_worker" } })
    expect(report.exitCode).toBe(0)
    expect(await first.exited).toBe(0)
    const { updates: [q] } = JSON.parse(await first.stdout.text())
    expect(q).toMatchObject({ objective: 1, question: "Which?", recommendation: "A" })
    const second = receive()
    await Bun.sleep(400)
    appendFileSync(join(root, "src/daemon/start.ts"), "\n// new version\n")
    commit()
    expect(status().pid).not.toBe(before.pid)
    expect(await second.exited).toBe(1)
    expect(await second.stderr.text()).toContain("interrupted")
    const third = receive()
    await Bun.sleep(400)
    expect(run("./bin/wf", "stop").exitCode).toBe(0)
    expect(await third.exited).toBe(1)
    expect(await third.stderr.text()).toContain("interrupted")
    const answer = "Use A.\nReason: safe."
    expect(run("./bin/wf", "start").exitCode).toBe(0)
    expect(Bun.spawnSync(["./bin/wf", "respond", q.ref], { cwd: root, env, stdin: Buffer.from(answer) }).exitCode).toBe(0)
    expect(JSON.parse(run("./bin/wf", "show", "1", "--json").stdout.toString()).lastDecision).toBe(answer)
  } finally {
    run("./bin/wf", "stop")
    rmSync(root, { recursive: true, force: true })
  }
}, 115000)
