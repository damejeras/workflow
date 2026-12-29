import { waiter } from "../opencode/waiter"
import { afterEach, expect, spyOn, test } from "bun:test"
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { OpenCodeUnavailable } from "../opencode/client"
import { Store } from "../storage/store"
import { Service } from "./service"
import { Coordinator, type Sessions } from "./reconcile"
import { gitProject } from "../delivery/git"
import questions from "../objectives/questions.json"
import { jevThreshold } from "../config.json"
import { token } from "../objectives/objective"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const contract = "## Desired state\n\nExactly one charge for repeated checkout."
const A = "ses_anna",
  B = "ses_bill",
  C = "ses_carla"

function git(path: string, ...args: string[]) {
  const cmd = Bun.spawnSync(["git", ...args], { cwd: path })
  if (cmd.exitCode) throw new Error(cmd.stderr.toString())
  return cmd.stdout.toString().trim()
}

const passing = () => questions.map(({ name, type }, i) => ({ name, type, probability: i < 3 ? 1 : 0 }))
async function offline() {
  throw new Error("offline")
}

async function fixture(legacy = true) {
  const root = mkdtempSync(join(tmpdir(), "workflow-test-"))
  mkdirSync(join(root, "config"))
  roots.push(root)
  const primary = join(root, "repositories/shop/main")
  git(root, "init", "-q", "-b", "main", primary)
  git(primary, "config", "user.email", "test@example.invalid")
  git(primary, "config", "user.name", "Test")
  git(primary, "commit", "-qm", "init", "--allow-empty")
  const base = git(primary, "rev-parse", "HEAD")
  const config = {
    worker: "a/gpt",
    reviewer: "b/opus",
    evaluator: "t/j",
    jevThreshold,
    pollSeconds: 10,
    idleSeconds: 10,
  }
  const peers = new Set<string>()
  const messages = new Map<string, string>()
  const sessions: Sessions = {
    async root(id) {
      return [A, B, C].includes(id)
    },
    async retire() {},
    async inspect(id) { expect(peers.has(id)).toBe(true) },
    async ensure({ id }) {
      peers.add(id)
    },
    async send(id, message, text) {
      expect(peers.has(id)).toBe(true)
      if (messages.has(message)) expect(messages.get(message)).toEqual(text)
      messages.set(message, text)
    },
    async status() {
      return { running: false, waiting: false, pending: false, updated: 0 }
    },
    async interrupt() {},
  }
  const database = join(root, "state.db")
  const jev: { ask: (text: string) => Promise<unknown> } = {
    async ask() {
      const scores = passing()
      scores[0].probability = 0.70
      return scores
    },
  }
  const service = () => {
    const project = gitProject(root, primary)
    const git = (repository: string) => repository === primary ? project : gitProject(root, repository)
    return new Service(
      new Coordinator(root, new Store(database), config, git, sessions),
      text => jev.ask(text),
    )
  }
  let api = service()
  function request(action: string, target = "", args: Record<string, string> = {}, session = A) {
    const ordinary = ["delegate", "respond", "receive"].includes(action)
    return api.handle({ action, target, session, args: ordinary ? args : { request: token(), ...args } })
  }
  const create = { contract }
  if (legacy) await request("delegate", "shop", create)
  const tick = async () => {
    await api.engine.tick()
    api.publish()
  }
  const current = () => api.engine.store.get(1)!
  const report = (args: Record<string, string>) =>
    request("report", "1", { round: current().round, ...args }, current().worker)
  return {
    root,
    primary,
    base,
    create,
    jev,
    request,
    current,
    report,
    tick,
    peers,
    messages,
    sessions,
    get api() {
      return api
    },
    restart() {
      api.engine.store.db.close()
      api = service()
      api.publish()
    },
  }
}

test("even one repository needs an exact folder name and ordinary primary before evaluation", async () => {
  const t = await fixture()
  await t.tick()
  const repository = t.primary
  const folder = join(t.root, "repositories")
  symlinkSync("shop", join(folder, "alias"))
  git(repository, "worktree", "add", "-qb", "linked", join(folder, "linked/main"))
  git(t.root, "init", "-q", "outside/main")
  let calls = 0
  t.jev.ask = async () => { calls++; return passing() }
  for (const path of ["", ".", "..", "shop/", "shop/../shop", "repositories/shop/main", repository, "alias", "missing", "linked", "Shop"])
    await expect(t.request("delegate", path, t.create)).rejects.toThrow()
  expect(calls).toBe(0)
  expect(t.api.engine.store.list()).toHaveLength(1)
  await expect(t.request("revise", "1", { ...t.create, repository, revision: "1" })).rejects.toThrow("fixed")
})

test("a blocked landing fences only its repository across restart, reassessment and cleanup", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  const folder = join(t.root, "repositories", "billing service")
  const repository = join(folder, "main")
  git(t.root, "init", "-qb", "trunk", repository)
  git(repository, "config", "user.email", "test@example.invalid")
  git(repository, "config", "user.name", "Test")
  git(repository, "commit", "-qm", "billing", "--allow-empty")
  const billing = await t.request("delegate", "billing service", t.create)
  expect(billing.id).toBe(2)
  expect(billing.repository).toBe(repository)
  await t.request("delegate", "shop", t.create)
  await t.request("delegate", "shop", { ...t.create, after: "2" })
  const get = (id: number) => t.api.engine.store.get(id)!
  const path = (id: number) => join(get(id).repository, "..", get(id).name)
  const approve = async (id: number) => {
    const o = get(id)
    git(path(id), "commit", "-qm", `change ${id}`, "--allow-empty")
    const commit = git(path(id), "rev-parse", "HEAD")
    await t.request("report", String(id), {
      approved: "true", round: o.round, base: o.base!, commit, evidence: "checks", account: "done",
    }, o.worker)
    return commit
  }
  await t.tick()
  expect(t.peers.size).toBe(6)
  expect((await t.request("show", "2")).repository).toBe(repository)
  const shop = path(1)
  const worker = path(2)
  // An ignored primary file collides only at the fast-forward.
  writeFileSync(join(t.primary, ".git/info/exclude"), "/private\n")
  writeFileSync(join(t.primary, "private"), "preserve")
  writeFileSync(join(shop, "private"), "candidate")
  git(shop, "add", "-f", "private")
  const candidate = await approve(1)
  await t.tick()
  expect(get(1).phase).toBe("landing")
  expect(get(1).intervention).toBeDefined()
  await approve(3)
  const previous = get(2)
  await approve(2)
  git(repository, "commit", "-qm", "advanced", "--allow-empty")
  const latest = git(repository, "rev-parse", "HEAD")
  t.restart()
  await t.tick()
  await t.tick()
  expect(get(2).round).not.toBe(previous.round)
  expect(get(2).base).toBe(latest)
  expect(get(2).reviewer).toBe(previous.reviewer)
  expect(get(2).assessment).toBeUndefined()
  git(worker, "reset", "--hard", latest)
  const landed = await approve(2)
  await t.tick()
  expect(git(repository, "rev-parse", "HEAD")).toBe(landed)
  expect(events().map(e => e.primary)).toEqual([repository])
  expect(get(4).commissioned).toBeUndefined()
  expect(existsSync(worker)).toBe(true)
  t.restart()
  await t.tick()
  expect(existsSync(worker)).toBe(false)
  expect(get(4).commissioned).toBe(true)
  expect(get(3).phase).toBe("assess")
  expect(git(shop, "rev-parse", "HEAD")).toBe(candidate)
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
  expect((await t.request("list")).accounts[0].text).toContain(repository)
}, 15000)

test("both peers start with visible project templates; verification needs the reviewed tree", async () => {
  const t = await fixture()
  const file = "AGENTS.md"
  writeFileSync(join(t.primary, file), "tracked")
  git(t.primary, "add", file)
  git(t.primary, "commit", "-qm", "project instructions")
  const base = git(t.primary, "rev-parse", "HEAD")
  for (const name of ["src/hooks", "src/setup.ts", "bin"])
    cpSync(join(import.meta.dir, "../..", name), join(t.root, name), { recursive: true })
  mkdirSync(join(t.root, "templates/shop"), { recursive: true })
  writeFileSync(join(t.root, "templates/shop", file), "local")
  writeFileSync(join(t.root, "templates/shop/new"), "new")
  expect(Bun.spawnSync(["./bin/setup"], { cwd: t.root }).exitCode).toBe(0)
  const ensure = t.sessions.ensure
  t.sessions.ensure = async input => {
    expect(readFileSync(join(input.directory, file), "utf8")).toBe("local")
    expect(readFileSync(join(input.directory, "new"), "utf8")).toBe("new")
    await ensure(input)
  }
  await t.tick()
  expect(t.messages.size).toBe(2)
  const name = t.current().name
  const project = gitProject(t.root, t.primary)
  const worker = await project.prepare(name, base)
  writeFileSync(join(t.root, "templates/shop", file), "later")
  expect(await project.resume(name)).toBe(worker)
  expect(readFileSync(join(worker, file), "utf8")).toBe("local")
  writeFileSync(join(worker, "new"), "mine")
  await expect(project.prepare(name, base)).rejects.toThrow("dirty")
  await expect(project.cleanup(name, base)).rejects.toThrow("dirty")
  git(worker, "add", "new")
  git(worker, "commit", "-qm", "adopt new")
  const commit = git(worker, "rev-parse", "HEAD")
  await expect(project.verify(name, base, commit)).rejects.toThrow("dirty")
  git(worker, "restore", file)
  await project.verify(name, base, commit)
})

function recordIntegrations(root: string) {
  const log = join(root, "events")
  mkdirSync(join(root, "src"))
  copyFileSync(join(import.meta.dir, "../hooks.ts"), join(root, "src/hooks.ts"))
  writeFileSync(join(root, "config/hooks.ts"), `
    import { appendFileSync } from "node:fs"
    import { defineHooks } from "../src/hooks"
    export default defineHooks({
      async integrated(event) {
        await Promise.resolve()
        appendFileSync("events", JSON.stringify(event) + "\\n")
      }
    })
  `)
  return () => existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    : []
}

test("a rejected hook leaves integration intact and a project hook cannot opt in", async () => {
  const t = await fixture()
  const file = join(t.root, "config/hooks.ts")
  writeFileSync(file, `
    export default {
      async integrated() {
        await Bun.write("started", "yes")
        throw new Error("after await")
      }
    }
  `)
  const error = spyOn(console, "error").mockImplementation(() => {})
  try {
    for (const id of [1, 2]) {
      if (id === 2) {
        unlinkSync(file)
        await t.request("delegate", "shop", t.create)
      }
      await t.tick()
      const o = t.api.engine.store.get(id)!
      const worker = join(t.root, "repositories/shop", o.name)
      const marker = join(t.root, "unsafe")
      mkdirSync(join(worker, "config"), { recursive: true })
      writeFileSync(join(worker, "config/hooks.ts"), `await Bun.write(${JSON.stringify(marker)}, "${id}")`)
      git(worker, "add", "config/hooks.ts")
      git(worker, "commit", "-qm", "project code")
      const commit = git(worker, "rev-parse", "HEAD")
      await t.request("report", String(id), {
        round: o.round, approved: "true", base: o.base!, commit, evidence: "checks", account: "done",
      }, o.worker)
      await t.tick()
      expect(git(t.primary, "rev-parse", "HEAD")).toBe(commit)
      expect(t.api.engine.store.get(id)).toBeUndefined()
      expect(existsSync(marker)).toBe(false)
      if (id === 1) {
        expect(readFileSync(join(t.root, "started"), "utf8")).toBe("yes")
        expect(error).toHaveBeenCalledWith("ERROR: integrated hook failed", { objective: id, commit })
      }
    }
    expect(error).toHaveBeenCalledTimes(1)
    expect(t.api.engine.store.accounts()).toHaveLength(2)
  } finally {
    error.mockRestore()
  }
})

test("creation reports only failed criteria and force only overrides quality findings", async () => {
  const t = await fixture()
  const args = { ...t.create, contract: "  # another contract\n" }
  const scores = passing()
  scores[0].probability = 0.69
  const submissions: string[] = []
  t.jev.ask = async text => {
    submissions.push(text)
    expect(t.api.engine.store.db.inTransaction).toBe(false)
    return scores
  }
  await expect(t.request("evaluate", "", { contract: args.contract })).rejects.toThrow("Unknown operation")
  scores[10].probability = 1
  const error = await t.request("delegate", "shop", args).catch(e => e.message)
  expect(submissions).toEqual([args.contract])
  expect(error).toBe("The intended result may be unclear.\nIt may be unclear which cases qualify for special treatment.")
  expect(t.api.engine.store.list()).toHaveLength(1)
  const forced = { ...args, force: "true" }
  await expect(t.request("delegate", "shop", forced, "ses_unknown")).rejects.toThrow("workspace root")
  await expect(t.request("delegate", "shop", { ...forced, contract: "no title" })).rejects.toThrow("heading")
  expect((await t.request("delegate", "shop", forced)).id).toBe(2)
  let calls = 0
  t.jev.ask = async () => {
    calls++
    return offline()
  }
  await expect(t.request("delegate", "shop", forced)).rejects.toThrow("offline")
  expect(calls).toBe(1)
  expect(t.api.engine.store.list()).toHaveLength(2)
})

test("even forced creation requires a complete valid Jev response", async () => {
  const t = await fixture()
  const args = { ...t.create, force: "true" }
  const scores = passing()
  for (const invalid of [
    [], scores.slice(1), [...scores, scores[0]], [scores[1], ...scores.slice(1)],
    [{ ...scores[0], type: "choice" }, ...scores.slice(1)],
    ...[-0.1, 1.1, NaN, Infinity, "1"].map(probability => [{ ...scores[0], probability }, ...scores.slice(1)]),
  ]) {
    t.jev.ask = async () => invalid
    await expect(t.request("delegate", "shop", args)).rejects.toThrow("Jev")
  }
  t.jev.ask = offline
  await expect(t.request("delegate", "shop", args)).rejects.toThrow("offline")
  expect(t.api.engine.store.list()).toHaveLength(1)
})

test("revision honors the configured minimum and preserves the assignment on rejection", async () => {
  const t = await fixture()
  await t.tick()
  const before = t.current()
  t.api.engine.config.jevThreshold = 0.8
  const args = { revision: "1", contract: "amended", request: "edit" }
  const scores = passing()
  scores[0].probability = 0.79
  t.jev.ask = async text => {
    expect(text).toBe(args.contract)
    return scores
  }
  await expect(t.request("revise", "1", args)).rejects.toThrow("The intended result may be unclear.")
  const forced = { ...args, force: "true", request: "forced" }
  await expect(t.request("revise", "1", { ...forced, revision: "2" })).rejects.toThrow("Changed")
  expect(t.current()).toEqual(before)
  await t.request("revise", "1", forced)
  expect(t.current()).toMatchObject({ contract: args.contract, revision: 2, worker: before.worker })
  t.jev.ask = offline
  expect((await t.request("revise", "1", forced)).replay).toBe(true)
  scores[0].probability = 0.8
  scores[3].probability = 0.2
  t.jev.ask = async () => scores.reverse()
  expect(await t.request("revise", "1", { ...args, revision: "2", contract: "at cutoff" })).toEqual({ id: 1, revision: 3 })
  expect(t.current().revision).toBe(3)
})
test("worker receipts and unread summaries survive closure", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  const name = t.current().name
  const path = (state: string) => join(t.root, "objectives", state, name + ".md")
  expect(existsSync(path("queued"))).toBe(true)
  await t.tick()
  expect(t.peers.size).toBe(2)
  expect(t.messages.size).toBe(2)
  expect(existsSync(path("active"))).toBe(true)
  expect(existsSync(path("queued"))).toBe(false)
  await expect(t.request("receive", "", {}, t.current().reviewer)).rejects.toThrow("workspace root")
  const approved = {
    round: t.current().round,
    request: "nochange",
    approved: "true",
    satisfied: t.base,
    base: t.base,
    account: "Already satisfied",
    evidence: "checkout retry test",
  }
  const worker = t.current().worker
  await expect(t.request("report", "1", approved, t.current().reviewer)).rejects.toThrow("unassigned")
  await t.report(approved)
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
  t.restart()
  expect(existsSync(path("active"))).toBe(false)
  expect(t.api.engine.store.list()).toHaveLength(0)
  expect((await t.request("report", "1", approved, worker)).replay).toBe(true)
  expect((await t.request("list")).accounts).toHaveLength(1)
  await t.request("ack", "1", { shown: "user acknowledged" }, B)
  expect(await t.request("receive")).toEqual({ updates: [{ objective: 1, kind: "satisfied", summary: "Already satisfied" }] })
  expect(await t.request("receive")).toEqual({ updates: [] })
  const next = await t.request("delegate", "shop", t.create)
  expect(next.id).toBe(2)
  expect(events()).toEqual([])
})

test("a fresh root can amend a legacy held question and fence old approval", async () => {
  const t = await fixture()
  await t.tick()
  const old = t.current()
  await t.report({ question: "Should a failed checkout count?", recommendation: "No" })
  const { ref } = t.current().intervention!
  t.api.engine.store.db.run(
    "UPDATE objectives SET body=json_set(body,'$.intervention.handler',?,'$.intervention.heldSince',?) WHERE id=1",
    [A, "2026-01-01T00:00:00Z"],
  )
  t.restart()
  expect((await t.request("show", "1")).intervention).not.toHaveProperty("handler")
  expect((await t.request("list")).objectives[0].attention).not.toHaveProperty("heldSince")
  const revised = contract + "\nFailed checkouts do not count."
  const answer = { ref, contract: revised, revision: "1" }
  const before = t.current()
  const scores = passing()
  scores[3].probability = 0.31
  t.jev.ask = async text => {
    expect(text).toBe(revised)
    return scores
  }
  await expect(t.request("revise", "1", answer, B)).rejects.toThrow("Information needed to check the work may be inaccessible.")
  const forced = { ...answer, request: "decision", force: "true" }
  t.jev.ask = offline
  await expect(t.request("revise", "1", forced, B)).rejects.toThrow("offline")
  expect(t.current()).toEqual(before)
  t.restart()
  t.jev.ask = async () => scores
  expect(await t.request("revise", "1", forced, B)).toEqual({ id: 1, revision: 2 })
  t.jev.ask = offline
  expect((await t.request("revise", "1", forced, B)).replay).toBe(true)
  t.jev.ask = async () => passing()
  await t.tick()
  expect(t.current().revision).toBe(2)
  expect([...t.messages.values()].filter((text) => text.includes(revised))).toHaveLength(2)
  await expect(t.report({ round: old.round, question: "obsolete" })).rejects.toThrow("Obsolete")
  await t.report({ question: "second" })
  await expect(t.request("respond", ref, { answer: "old" }, B)).rejects.toThrow("Stale")
})

test("a lost prompt acknowledgment and restart reuse both peer and prompt identities", async () => {
  const t = await fixture()
  const send = t.sessions.send
  t.sessions.send = async (...args) => {
    await send(...args)
    if (args[3]) throw new Error("lost reply")
  }
  await t.tick()
  expect(t.current().phase).toBe("dispatch")
  t.sessions.send = send
  t.restart()
  t.api.engine.store.save({ ...t.current(), retryAt: 0 })
  await t.tick()
  expect(t.peers.size).toBe(2)
  expect(t.messages.size).toBe(2)
  expect(t.current().phase).toBe("working")
})

test("resolving exhausted idle recovery delivers the decision to both peers across restart", async () => {
  const t = await fixture()
  await t.tick()
  const { worker, reviewer, round } = t.current()
  for (let i = 0; i < 3; i++) {
    expect(t.current().intervention).toBeUndefined()
    t.api.engine.store.save({ ...t.current(), updated: 0 })
    await t.tick()
  }
  expect(t.messages.size).toBe(4) // two assignments and two nudges
  expect(t.current().intervention?.question).toContain("idle")
  const { ref } = t.current().intervention!
  const decision = "Resume from the existing checkout"
  const basis = "Both histories confirm the edits are intact"
  const answer = { answer: decision + ". " + basis }
  await expect(t.request("respond", ref, answer, worker)).rejects.toThrow("workspace root")
  await expect(t.request("respond", "int_old", answer)).rejects.toThrow("Stale")
  await t.request("respond", ref, answer, B)
  const accepted = t.current()
  await expect(t.request("respond", ref, answer)).rejects.toThrow("Stale")
  expect(t.current()).toEqual(accepted)

  const send = t.sessions.send
  const deliveries: { id: string; message: string; text: string }[] = []
  t.sessions.send = async (id, message, text, resume, delivery) => {
    await send(id, message, text, resume, delivery)
    if (!text) return
    deliveries.push({ id, message, text })
    if (id === worker && deliveries.length === 2) throw new Error("lost worker receipt")
  }
  await t.tick()
  expect(t.current().phase).toBe("dispatch")
  t.restart()
  t.api.engine.store.save({ ...t.current(), retryAt: 0 })
  await t.tick()
  expect(t.current()).toMatchObject({ phase: "working", revision: 1, contract, worker, reviewer })
  expect(t.current().round).not.toBe(round)
  expect(t.peers.size).toBe(2)
  const first = deliveries.slice(0, 2)
  expect(first.map(d => d.id)).toEqual([reviewer, worker])
  expect(first[0].message).not.toBe(first[1].message)
  expect(deliveries.slice(2)).toEqual(first)
  for (const { text } of first) {
    expect(text).toContain(decision)
    expect(text).toContain(basis)
  }
  await expect(t.report({ round, question: "obsolete" })).rejects.toThrow("Obsolete")
})

test("release holds survive restart and landing recovers after Git succeeded before closure", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await t.tick()
  const worker = join(t.root, "repositories/shop", t.current().name)
  writeFileSync(join(worker, "result"), "verified")
  git(worker, "add", "result")
  git(worker, "commit", "-qm", "Keep one charge")
  const commit = git(worker, "rev-parse", "HEAD")
  const hold = await t.request("hold", "", { reason: "bad release" })
  const summary = "It's \"safe\"\n$(echo data) 🐝 \\"
  await t.report({ approved: "true", base: t.base, commit, evidence: "ran checks", account: summary })
  t.restart()
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
  await t.request("clear-hold", hold.reference, { evidence: "verified fix" })
  const project = t.api.engine.git(t.primary)
  const land = project.land
  project.land = async (...args) => {
    await expect(t.request("hold", "", { reason: "test" })).rejects.toThrow("integration")
    await land(...args)
    throw new Error("lost response")
  }
  await t.tick()
  expect(t.current().phase).toBe("landing")
  expect(events()).toEqual([])
  t.restart()
  await t.request("respond", t.current().intervention!.ref, { answer: "Retry, checked Git" })
  await t.tick()
  expect(readFileSync(join(t.primary, "result"), "utf8")).toBe("verified")
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(commit)
  expect(t.api.engine.store.accounts()).toHaveLength(1)
  writeFileSync(join(worker, "result"), "unstaged after recovery")
  await t.tick()
  expect(existsSync(worker)).toBe(false)
  t.restart()
  await t.tick()
  expect(events()).toEqual([{
    objective: { id: 1, title: "Desired state", summary },
    primary: t.primary, previous: t.base, commit,
  }])
})

test("integration survives subscription cleanup, restart and account acknowledgment", async () => {
  const t = await fixture()
  const other = "ses_other"
  t.sessions.root = async () => true
  await t.request("show", "1", { follow: "true" }, B)
  await t.tick()
  const path = join(t.root, "repositories/shop", t.current().name)
  git(path, "commit", "-qm", "deliver", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  await t.report({ approved: "true", base: t.base, commit, evidence: "checks", account: "private summary" })
  const status = t.sessions.status
  t.sessions.status = async id => ({ ...await status(id), running: id === A, waiting: id === B })
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(commit)
  expect(t.api.engine.store.db.query("SELECT * FROM subscriptions").all()).toEqual([])
  t.restart()
  await t.request("ack", "1", { shown: "already shown" }, other)
  expect(await t.request("receive", "", {}, other)).toEqual({ updates: [] })
  for (const session of [A, B]) {
    expect(await t.request("receive", "", {}, session)).toEqual({
      updates: [{ objective: 1, kind: "integrated", summary: "private summary" }],
    })
    expect(await t.request("receive", "", {}, session)).toEqual({ updates: [] })
  }
})

test("a moved primary requires the original pair to reassess without losing local commits", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await t.tick()
  const o = t.current()
  const path = join(t.root, "repositories/shop", o.name)
  git(path, "commit", "--allow-empty", "-qm", "candidate")
  const commit = git(path, "rev-parse", "HEAD")
  await t.report({ approved: "true", base: t.base, commit, evidence: "tests", account: "done" })
  git(t.primary, "commit", "-qm", "other", "--allow-empty")
  await t.tick()
  await t.tick()
  expect(t.current().phase).toBe("working")
  expect(t.current().worker).toBe(o.worker)
  expect(t.current().base).toBe(git(t.primary, "rev-parse", "HEAD"))
  expect(git(path, "rev-parse", "HEAD")).toBe(commit)
  await t.request("withdraw", "1", { revision: "1" })
  await t.tick()
  expect(t.current()).toBeUndefined()
  expect(existsSync(path)).toBe(true)
  expect(events()).toEqual([])
})

test("withdrawing a prerequisite cannot silently start a dependent assignment", async () => {
  const t = await fixture()
  await t.request("delegate", "shop", { ...t.create, after: "1" })
  await t.request("withdraw", "1", { revision: "1" })
  await t.tick()
  expect(t.peers.size).toBe(0)
  expect(t.api.engine.store.get(2)?.intervention?.question).toContain("withdrawn")
})

test("followers see current details; readers can answer without following", async () => {
  const t = await fixture()
  const follow = { follow: "true", request: "refresh" }
  expect(await t.request("show", "1", follow, B)).toMatchObject({ following: true, state: "queued" })
  await t.tick()
  const worker = t.current().worker
  for (const session of ["", worker, C]) {
    expect((await t.request("show", "1", {}, session)).state).toBe("active")
    expect((await t.request("list", "", {}, session)).objectives).toHaveLength(1)
    expect((await t.request("status", "", {}, session)).state).toBe("running")
  }
  await expect(t.request("show", "1", follow, worker)).rejects.toThrow("workspace root")
  await expect(t.request("show", "99", follow, C)).rejects.toThrow("closed")
  await t.report({ question: "First" })
  t.restart()
  const ref = t.current().intervention!.ref
  expect(await t.request("show", "1", follow, B)).toMatchObject({
    following: true, state: "blocked", intervention: { ref, question: "First" },
  })
  await t.tick()
  expect(await t.request("receive", "", {}, C)).toEqual({ updates: [] })
  expect((await t.request("receive", "", {}, B)).updates[0].ref).toBe(ref)
  const answer = { answer: "Proceed because verified" }
  await expect(t.request("respond", ref, { answer: " " }, C)).rejects.toThrow("decision")
  const eligible = t.sessions.root
  t.sessions.root = async id => id === C
  await expect(t.request("respond", ref, answer, B)).rejects.toThrow("workspace root")
  await t.request("respond", ref, answer, C)
  t.sessions.root = eligible
  await t.tick()
  await t.report({ question: "Second" })
  const replacement = t.current()
  expect(replacement.intervention!.ref).not.toBe(ref)
  expect((await t.request("receive", "", {}, B)).updates[0].ref).toBe(replacement.intervention!.ref)
  await expect(t.request("respond", ref, answer, B)).rejects.toThrow("Stale")
  expect(t.current()).toEqual(replacement)
  expect(await t.request("receive", "", {}, C)).toEqual({ updates: [] })
})

test("closure during root verification refuses follow; fresh roots can manage closed work", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ approved: "true", base: t.base, satisfied: t.base, account: "done", evidence: "checks" })
  const verified = Promise.withResolvers<boolean>()
  t.sessions.root = async id => id === B ? verified.promise : id === A
  const follow = t.request("show", "1", { follow: "true" }, B)
  await t.tick()
  verified.resolve(true)
  await expect(follow).rejects.toThrow("closed")
  expect(await t.request("receive", "", {}, B)).toEqual({ updates: [] })
  const hold = await t.request("hold", "", { reason: "release failed" }, B)
  await t.request("clear-hold", hold.reference, { evidence: "verified" }, B)
  await t.request("ack", "1", { shown: "last reply" }, B)
  t.api.engine.store.db.run("INSERT INTO cleanup VALUES ('old','/shop/main','base','locked')")
  expect((await t.request("retry-cleanup", "old", {}, B)).name).toBe("old")
  expect(await t.request("receive", "", {}, B)).toEqual({ updates: [] })
})

test("an answer committed during evaluation fences the competing amendment", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ question: "clarify" })
  const ref = t.current().intervention!.ref
  const answer = { answer: "retry (restored service)" }
  t.jev.ask = async () => {
    await t.request("respond", ref, answer, C)
    return passing()
  }
  await expect(t.request("revise", "1", {
    ref, revision: "1", contract: "replacement",
  }, B)).rejects.toThrow("Changed")
  expect(t.current()).toMatchObject({ contract, revision: 1, lastDecision: "retry (restored service)" })
  expect(t.current().intervention).toBeUndefined()
  await expect(t.request("respond", ref, answer, C)).rejects.toThrow("Stale")
})

test("a legacy check is neither assigned nor run when integrating an approved commit", async () => {
  const t = await fixture()
  const marker = join(t.root, "legacy-check-ran")
  Object.assign(t.api.engine.config, { check: ["sh", "-c", 'touch "$1"; exit 1', "check", marker] })
  await t.tick()
  expect(t.messages.size).toBe(2)
  for (const text of t.messages.values()) expect(text).not.toContain(marker)
  const path = join(t.root, "repositories/shop", t.current().name)
  git(path, "commit", "-qm", "approved", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  const report = { base: t.base, commit, evidence: "tests", account: "done" }
  await expect(t.report(report)).rejects.toThrow("Independent approval")
  await t.report({ ...report, approved: "true" })
  await t.tick()
  expect(existsSync(marker)).toBe(false)
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(commit)
  expect(t.current()).toBeUndefined()
})

test("a dirty checkout returns the change to its pair; only the landed assignment is discarded", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await t.tick()
  const o = t.current()
  const path = join(t.root, "repositories/shop", o.name)
  git(path, "commit", "-qm", "test", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  const report = { approved: "true", base: t.base, commit, evidence: "e", account: "changed" }
  writeFileSync(join(path, "scratch"), "untracked")
  await t.report(report)
  await t.tick()
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
  expect(t.current().round).not.toBe(o.round)
  expect(t.current().reviewer).toBe(o.reviewer)
  expect(events()).toEqual([])
  unlinkSync(join(path, "scratch"))
  await t.report(report)
  await t.tick()
  expect(t.current()).toBeUndefined()
  const other = join(t.root, "repositories/shop", "other")
  git(t.primary, "worktree", "add", "-b", "other", other, commit)
  writeFileSync(join(other, "private"), "keep")
  symlinkSync(other, join(path, "link"))
  writeFileSync(join(t.primary, ".git/info/exclude"), "/.checks/\n")
  mkdirSync(join(path, ".checks"))
  writeFileSync(join(path, ".checks/err"), "ignored")
  expect(git(path, "check-ignore", ".checks/err")).toBe(".checks/err")
  writeFileSync(join(path, "scratch"), "untracked")
  writeFileSync(join(path, "result"), "staged")
  git(path, "add", "result")
  writeFileSync(join(path, "result"), "unstaged")
  git(t.primary, "worktree", "lock", path)
  await t.tick()
  const [cleanup] = (await t.request("list")).cleanup
  expect(cleanup.repository).toBe(t.primary)
  expect(cleanup.error).toContain("locked")
  await t.request("ack", "1", { shown: "user acknowledged" })
  t.restart()
  git(t.primary, "worktree", "unlock", path)
  expect((await t.request("retry-cleanup", o.name)).repository).toBe(t.primary)
  await t.tick()
  expect((await t.request("list")).cleanup).toEqual([])
  expect(existsSync(path)).toBe(false)
  expect(git(t.primary, "branch", "--list", `objective/${o.name}`)).toBe("")
  expect(git(other, "rev-parse", "HEAD")).toBe(commit)
  expect(readFileSync(join(other, "private"), "utf8")).toBe("keep")
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(commit)
  expect(events()).toHaveLength(1)
})
test("owner withdrawal fences a verification result that arrives after cancellation", async () => {
  const t = await fixture()
  await t.tick()
  const path = join(t.root, "repositories/shop", t.current().name)
  git(path, "commit", "-qm", "will cancel", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  await t.report({ approved: "true", base: t.base, commit, evidence: "e", account: "changed" })
  const project = t.api.engine.git(t.primary)
  const verify = project.verify
  project.verify = async (...args) => {
    await verify(...args)
    await t.request("withdraw", "1", { revision: "1" })
  }
  await t.tick()
  expect(t.current().phase).toBe("withdrawing")
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
})

test("service outages back off without consuming permanent-error attempts or leaking report IDs", async () => {
  const t = await fixture()
  const ensure = t.sessions.ensure
  t.sessions.ensure = async () => {
    throw new OpenCodeUnavailable("service offline")
  }
  for (let i = 0; i < 4; i++) {
    await t.tick()
    expect(t.current().attempts).toBe(0)
    expect(t.current().intervention).toBeUndefined()
    expect(t.current().retryAt).toBeGreaterThan(t.api.engine.store.now())
    t.api.engine.store.save({ ...t.current(), retryAt: 0 })
  }
  t.sessions.ensure = ensure
  await t.tick()
  expect(t.current().phase).toBe("working")
  const visible = await t.request("show", "1")
  expect(visible).not.toHaveProperty("round")
  expect(visible).not.toHaveProperty("origin")
  expect(visible).not.toHaveProperty("dispatch")
})

test("operational resolution preserves the partially delivered assignment and accepted messages", async () => {
  const t = await fixture()
  const send = t.sessions.send
  t.sessions.send = async (...args) => {
    await send(...args)
    if (args[3]) throw new Error("prompt response interrupted")
  }
  for (let i = 0; i < 3; i++) {
    await t.tick()
    t.api.engine.store.save({ ...t.current(), retryAt: 0 })
  }
  const round = t.current().round
  const { ref } = t.current().intervention!
  await t.request("respond", ref, { answer: "Retry original prompt, API restored" })
  t.sessions.send = send
  await t.tick()
  expect(t.current().phase).toBe("working")
  expect(t.current().round).toBe(round)
  expect(t.messages.size).toBe(2)
})

test("a waiting session sees later delegations and batches only current questions", async () => {
  const t = await fixture()
  await t.tick()
  const waiting = t.request("receive")
  await t.request("delegate", "shop", t.create)
  await t.tick()
  const store = t.api.engine.store
  const second = store.get(2)!
  await t.request("report", "2", {
    round: second.round, question: "Second?", recommendation: "Use B",
  }, second.worker)
  const ref = store.get(2)!.intervention!.ref
  expect((await waiting).updates).toEqual([
    { objective: 2, kind: "blocked", title: second.title, ref, question: "Second?", recommendation: "Use B" },
  ])
  await t.request("show", "2", { follow: "true" }, B)
  await t.report({ question: "First?" })
  const stale = t.current().intervention!.ref
  await t.request("show", "1", { follow: "true" }, B)
  const answer = { answer: "Yes, consistent with the contract" }
  const race = await Promise.allSettled([A, B].map(session => t.request("respond", stale, answer, session)))
  expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1)
  await t.tick()
  expect([...t.messages.values()].filter(text => text.includes(answer.answer))).toHaveLength(2)
  await t.report({ question: "Replacement?", recommendation: "Yes" })
  const fresh = t.current().intervention!.ref
  expect((await t.request("receive", "", {}, B)).updates.map(u => u.ref).sort()).toEqual([ref, fresh].sort())
  expect((await t.request("receive")).updates.map(u => u.ref)).toEqual([fresh])
  expect(await t.request("receive", "", {}, C)).toEqual({ updates: [] })
  await expect(t.request("respond", stale, answer)).rejects.toThrow("Stale")
})

test("a stale question does not end a wait; withdrawal of the last objective does", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ question: "Old?" })
  const ref = t.current().intervention!.ref
  await t.request("withdraw", "1", { revision: "1", ref })
  const wait = t.request("receive")
  await t.tick()
  expect(await wait).toEqual({ updates: [] })
  await expect(t.request("respond", ref, { answer: "Yes" })).rejects.toThrow("Stale")
})

test("drain and disconnect release pending receives without consuming a concurrent report", async () => {
  const t = await fixture()
  await t.tick()
  const inbox = t.api.inbox
  const controller = new AbortController()
  const disconnected = inbox.receive(A, async () => {}, controller.signal)
  controller.abort()
  await expect(disconnected).rejects.toThrow("interrupted")
  const waiting = t.request("receive")
  await Promise.resolve()
  const report = t.report({ question: "Ready?" })
  inbox.stop()
  await expect(waiting).rejects.toThrow("interrupted")
  await report
  t.restart()
  expect((await t.request("receive")).updates[0].question).toBe("Ready?")
})

test("upgrade preserves live blocks, worker receipts and legacy unread completions once", async () => {
  const t = await fixture()
  await t.tick()
  const args = { question: "Which?", recommendation: "A", request: "old-report" }
  await t.report(args)
  const { db } = t.api.engine.store
  const ref = t.current().intervention!.ref
  // Recreate the exact previous schema, including an already injected notice.
  db.exec(`DROP TABLE rejections; DROP TABLE reservations; DROP TABLE teams; DROP TABLE inbox;
    INSERT INTO events(session,objective,kind,message,injected) VALUES
      ('ses_anna',1,'blocked','msg_old',1), ('ses_anna',9,'integrated',NULL,0);
    INSERT INTO accounts VALUES (9,'previous summary')`)
  t.restart()
  expect((await t.report(args)).replay).toBe(true)
  expect((await t.request("receive")).updates).toEqual(expect.arrayContaining([
    expect.objectContaining({ ref, question: "Which?", recommendation: "A" }),
    { objective: 9, kind: "integrated", summary: "previous summary" },
  ]))
  t.restart()
  expect(t.api.engine.store.db.query("SELECT * FROM inbox").all()).toEqual([])
  await t.request("respond", ref, { answer: "A matches the contract" })
  await t.tick()
  expect(t.current().phase).toBe("working")
})

test("overlapping receive during root verification cannot steal a ready question", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ question: "Ready?" })
  const check = Promise.withResolvers<boolean>()
  t.sessions.root = () => check.promise
  const first = t.request("receive")
  await expect(t.request("receive")).rejects.toThrow("already pending")
  check.resolve(true)
  expect((await first).updates[0].question).toBe("Ready?")
})

const handles: ReturnType<typeof waiter>[] = []
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
})

function leaseFor(signal: AbortSignal, root: string) {
  const handle = waiter(signal, root)
  handles.push(handle)
  return handle
}

async function background() {
  const t = await fixture(false)
  const controller = new AbortController()
  const lease = leaseFor(controller.signal, t.root)
  const args = { contract, invocation: "call", waiter: lease.key }
  const delegate = (changes = {}) => t.request("team", "shop", { ...args, ...changes })
  const watch = (observed = "", id = "1") => t.request("watch", id, { ...args, observed })
  const dispatch = async () => {
    await delegate()
    await t.tick()
    const { notice, text } = await watch()
    expect(text).toContain(t.current().reviewer)
    expect(text).toContain(t.current().worker)
    expect(text).toContain(join(t.root, "repositories/shop", t.current().name))
    expect(t.messages.size).toBe(0)
    await watch(notice)
    await t.tick()
    expect(t.current().phase).toBe("working")
    expect(t.messages.size).toBe(2)
  }
  const approve = async (commit?: string, base = t.current().base!) => {
    const evidence = { base, approved: "true", evidence: "verified", round: t.current().round,
      ...(commit ? { commit } : { satisfied: base }) }
    await t.request("verdict", "1", evidence, t.current().reviewer)
    await t.report({ ...evidence, account: "done" })
  }
  return { t, args, controller, delegate, watch, dispatch, approve }
}

test("team screening and concurrent admission bind exact text, caller and invocation", async () => {
  const { t, delegate, watch } = await background()
  await expect(delegate({ contract: "no title", force: "true" })).rejects.toThrow("heading")
  t.jev.ask = offline
  await expect(delegate({ force: "true" })).rejects.toThrow("offline")
  t.jev.ask = async () => []
  await expect(delegate({ force: "true" })).rejects.toThrow("Jev")
  t.jev.ask = async text => {
    expect(text).toBe(contract)
    const scores = passing()
    scores[0].probability = 0
    return scores
  }
  expect(await delegate()).toEqual({ concerns: ["The intended result may be unclear."] })
  expect(t.current()).toBeUndefined()
  await expect(delegate({ force: "true" })).rejects.toThrow("different input")
  const calls = await Promise.allSettled(["a", "b"].map(invocation => delegate({ invocation, force: "true" })))
  expect(calls.filter(r => r.status === "fulfilled")).toHaveLength(1)
  expect(String(calls.find(r => r.status === "rejected")!.reason)).toContain("Duplicate objective #1")
  const invocation = calls[0].status === "fulfilled" ? "a" : "b"
  expect(await delegate({ invocation, force: "true" })).toEqual({ id: 1 })
  await expect(delegate({ invocation })).rejects.toThrow("different input")
  t.jev.ask = async () => passing()
  expect(await delegate({ invocation: "second", contract: contract + "\nSecond authorized check" })).toEqual({ id: 2 })
  await t.tick()
  const first = await watch()
  const second = await watch("", "2")
  expect(first.notice).not.toBe(second.notice)
  await watch(second.notice)
  await watch(second.notice, "2")
  t.restart()
  await t.tick()
  expect(t.current().phase).toBe("dispatch")
  expect(t.api.engine.store.get(2)!.phase).toBe("working")
  expect(t.messages.size).toBe(2)
})

test("expired notice cannot dispatch; retry gets new ID; cleanup preserves changed work", async () => {
  const { t, delegate, watch } = await background()
  await delegate()
  await t.tick()
  const path = join(t.root, "repositories/shop", t.current().name, "precious")
  writeFileSync(path, "keep")
  const { notice } = await watch()
  t.api.engine.store.db.run("UPDATE teams SET deadline=1")
  await expect(watch(notice)).rejects.toThrow("expired")
  await t.tick()
  expect(t.messages.size).toBe(0)
  expect(readFileSync(path, "utf8")).toBe("keep")
  expect((await t.request("list")).cleanup).toHaveLength(1)
  expect(await delegate({ invocation: "fresh" })).toEqual({ id: 2 })
  await expect(watch(notice)).rejects.toThrow("expired")
})

test("cancellation after observation before dispatch releases untouched checkout", async () => {
  const { t, delegate, controller, watch } = await background()
  await delegate()
  await t.tick()
  const path = join(t.root, "repositories/shop", t.current().name)
  await watch((await watch()).notice)
  controller.abort()
  await t.tick()
  expect(t.messages.size).toBe(0)
  expect(existsSync(path)).toBe(false)
  expect(await delegate({ invocation: "fresh", waiter: leaseFor(new AbortController().signal, t.root).key })).toEqual({ id: 2 })
})

test("only matching verdict and worker can close, primary advance fences both and replay survives restart", async () => {
  const { t, dispatch, delegate, watch, approve } = await background()
  await dispatch()
  const { worker, reviewer, round } = t.current()
  const args = { base: t.base, round, approved: "true", account: "ok", evidence: "ok", satisfied: t.base }
  await expect(t.report(args)).rejects.toThrow("matching")
  await expect(t.request("verdict", "1", args, worker)).rejects.toThrow("unassigned")
  await t.request("verdict", "1", args, reviewer)
  await expect(t.report({ ...args, satisfied: "", commit: "a".repeat(40) })).rejects.toThrow("matching")
  await t.report(args)
  git(t.primary, "commit", "-qm", "advance", "--allow-empty")
  await t.tick()
  await t.tick()
  expect(t.current().round).not.toBe(round)
  expect(t.current().verdict).toBeUndefined()
  await expect(t.request("verdict", "1", args, reviewer)).rejects.toThrow("Obsolete")
  await approve()
  await t.tick()
  t.restart()
  expect(await delegate()).toEqual({ id: 1 })
  expect(await watch()).toEqual({ result: { unchanged: git(t.primary, "rev-parse", "HEAD") } })
  await expect(delegate({ invocation: "other" })).rejects.toThrow("unchanged")
})

test("loss at final primary read blocks landing; explicit single recovery after restart returns commit", async () => {
  const { t, controller, dispatch, approve, delegate } = await background()
  await dispatch()
  const path = join(t.root, "repositories/shop", t.current().name)
  git(path, "commit", "-qm", "reviewed message", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  await approve(commit)
  const project = t.api.engine.git(t.primary)
  const primary = project.primary
  let reads = 0
  project.primary = async () => {
    const tip = await primary()
    if (++reads === 2) controller.abort()
    return tip
  }
  await t.tick()
  expect(t.current().phase).toBe("assess")
  t.restart()
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
  expect((await t.request("list")).objectives[0].waiter).toContain("missing")
  expect((await t.request("show", "1")).waiter).toContain("missing")
  const key = () => leaseFor(new AbortController().signal, t.root).key
  await expect(delegate({ invocation: "fresh", waiter: key() })).rejects.toThrow("Duplicate")
  const recovery = { waiter: key() }
  await expect(t.request("recover", "1", recovery, B)).rejects.toThrow("direction")
  await t.request("recover", "1", { ...recovery, direction: "owner confirms" }, B)
  await expect(t.request("recover", "1", { waiter: key(), unexpected: "true" }, C)).rejects.toThrow("Already")
  t.restart()
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(commit)
  expect(await t.request("watch", "1", recovery, B)).toEqual({ result: { commit } })
})

test("late hold prevents no-change closure, revision supersedes wait and requires new verdict", async () => {
  const { t, dispatch, approve, watch } = await background()
  await dispatch()
  await approve()
  const project = t.api.engine.git(t.primary)
  const primary = project.primary
  let reads = 0
  project.primary = async () => {
    if (++reads === 2) await t.request("hold", "", { reason: "late" })
    return primary()
  }
  await t.tick()
  expect(t.current().phase).toBe("assess")
  await t.request("revise", "1", { contract: "# Revised", revision: "1" })
  await expect(watch()).rejects.toThrow("Superseded")
  expect(t.current().verdict).toBeUndefined()
  await t.request("recover", "1", { waiter: leaseFor(new AbortController().signal, t.root).key, unexpected: "true" }, B)
  await t.tick()
  expect(t.current().phase).toBe("working")
  await t.request("withdraw", "1", { revision: "2" })
  await t.tick()
  expect(t.current()).toBeUndefined()
})

test("one alert per idle or permission episode, no nudge over pending questions", async () => {
  const { t, dispatch } = await background()
  await dispatch()
  const o = t.current()
  o.updated = 1
  t.api.engine.store.save(o)
  const alerts: string[] = []
  t.sessions.send = async (session, _, text) => { expect(session).toBe(A); alerts.push(text) }
  const status = { waiting: false, pending: true, running: false, updated: 1 }
  t.sessions.status = async () => status
  await t.tick()
  await t.tick()
  expect(alerts).toHaveLength(1)
  status.updated++
  status.waiting = true
  await t.tick()
  await t.tick()
  expect(alerts).toHaveLength(2)
  expect(t.current().intervention).toBeUndefined()
})
