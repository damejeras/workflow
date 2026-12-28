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

async function fixture() {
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
  const wakes: { session: string; message: string; resume: boolean; delivery?: string }[] = []
  const sessions: Sessions = {
    async root(id) {
      return [A, B, C].includes(id)
    },
    async ensure({ id }) {
      peers.add(id)
    },
    async send(id, message, text, resume, delivery) {
      if (!text) {
        wakes.push({ session: id, message, resume, delivery })
        return
      }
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
    return api.handle({ action, target, session, args: { request: token(), ...args } })
  }
  const create = { repository: primary, request: "first", title: "Order retries", contract, authorized: "owner" }
  await request("create", "", create)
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
    wakes,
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

test("even one repository needs an exact ordinary primary path before evaluation", async () => {
  const t = await fixture()
  await t.tick()
  const { repository, ...args } = t.create
  const folder = join(t.root, "repositories")
  symlinkSync("shop", join(folder, "alias"))
  git(repository, "worktree", "add", "-qb", "linked", join(folder, "linked/main"))
  git(t.root, "init", "-q", "outside/main")
  let calls = 0
  t.jev.ask = async () => { calls++; return passing() }
  for (const path of [
    undefined, "repositories/shop/main", `${repository}/`, `${repository}/../main`,
    join(folder, "alias/main"), join(folder, "missing/main"), join(t.root, "outside/main"),
    join(folder, "shop", t.current().name), join(folder, "linked/main"),
  ]) {
    await expect(t.request("create", "", {
      ...args, request: "invalid", ...(path === undefined ? {} : { repository: path }),
    })).rejects.toThrow()
  }
  expect(calls).toBe(0)
  expect(t.api.engine.store.list()).toHaveLength(1)
  await expect(t.request("revise", "1", { ...args, repository, revision: "1" })).rejects.toThrow("fixed")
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
  const billing = await t.request("create", "", { ...t.create, request: "billing", repository })
  expect(billing.id).toBe(2)
  expect(billing.repository).toBe(repository)
  await t.request("create", "", { ...t.create, request: "more-shop" })
  await t.request("create", "", { ...t.create, request: "ordered", after: "2" })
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
        await t.request("create", "", { ...t.create, request: "second" })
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
  const args = { ...t.create, contract: "  another contract\n", request: "ordinary" }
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
  const error = await t.request("create", "", args).catch(e => e.message)
  expect(submissions).toEqual([args.contract])
  expect(error).toBe("The intended result may be unclear.\nIt may be unclear which cases qualify for special treatment.")
  expect(t.api.engine.store.list()).toHaveLength(1)
  const forced = { ...args, request: "override", force: "true" }
  await expect(t.request("create", "", forced, "ses_unknown")).rejects.toThrow("workspace root")
  await expect(t.request("create", "", { ...forced, authorized: "" })).rejects.toThrow("authorized")
  await expect(t.request("create", "", { ...forced, title: "a\nb" })).rejects.toThrow("one line")
  expect((await t.request("create", "", forced)).id).toBe(2)
  let calls = 0
  t.jev.ask = async () => {
    calls++
    return offline()
  }
  expect((await t.request("create", "", forced)).replay).toBe(true)
  expect(calls).toBe(0)
  await expect(t.request("create", "", { ...args, request: forced.request })).rejects.toThrow("reused")
  expect(t.api.engine.store.list()).toHaveLength(2)
})

test("even forced creation requires a complete valid Jev response", async () => {
  const t = await fixture()
  const args = { ...t.create, request: "new", force: "true" }
  const scores = passing()
  for (const invalid of [
    [], scores.slice(1), [...scores, scores[0]], [scores[1], ...scores.slice(1)],
    [{ ...scores[0], type: "choice" }, ...scores.slice(1)],
    ...[-0.1, 1.1, NaN, Infinity, "1"].map(probability => [{ ...scores[0], probability }, ...scores.slice(1)]),
  ]) {
    t.jev.ask = async () => invalid
    await expect(t.request("create", "", args)).rejects.toThrow("Jev")
  }
  t.jev.ask = offline
  await expect(t.request("create", "", args)).rejects.toThrow("offline")
  expect(t.api.engine.store.list()).toHaveLength(1)
})

test("revision honors the configured minimum and preserves the assignment on rejection", async () => {
  const t = await fixture()
  await t.tick()
  const before = t.current()
  t.api.engine.config.jevThreshold = 0.8
  const args = { revision: "1", authorized: "owner", contract: "amended", request: "edit" }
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
test("creation is evaluated, idempotent and survives closure without keeping the contract", async () => {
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
  expect(await t.request("context", "", {}, t.current().reviewer)).toBe("")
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
  expect((await t.request("create", "", t.create)).replay).toBe(true)
  expect((await t.request("report", "1", approved, worker)).replay).toBe(true)
  expect(await t.request("context")).toContain("accounts pending")
  await t.request("ack", "1", { shown: "user acknowledged" }, B)
  expect(t.wakes.map(w => w.session)).toEqual([A])
  const notification = await t.request("context")
  expect(notification).toContain('objective="1" type="satisfied"')
  expect(notification).not.toContain("Already satisfied")
  await t.request("context", "", { received: notification.match(/event id="(\d+)"/)[1] })
  expect(await t.request("context")).toBe("")
  const next = await t.request("create", "", { ...t.create, request: "second" })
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
  const answer = {
    ref,
    contract: revised,
    decision: "Exclude failures",
    basis: "owner answer",
    authorized: "yes",
  }
  const before = t.current()
  const scores = passing()
  scores[3].probability = 0.31
  t.jev.ask = async text => {
    expect(text).toBe(revised)
    return scores
  }
  await expect(t.request("resolve", "1", answer, B)).rejects.toThrow("Information needed to check the work may be inaccessible.")
  const forced = { ...answer, request: "decision", force: "true" }
  await expect(t.request("resolve", "1", { ...forced, authorized: "" }, B)).rejects.toThrow("authorized")
  t.jev.ask = offline
  await expect(t.request("resolve", "1", forced, B)).rejects.toThrow("offline")
  expect(t.current()).toEqual(before)
  t.restart()
  t.jev.ask = async () => scores
  expect(await t.request("resolve", "1", forced, B)).toEqual({ id: 1, revision: 2, resolved: true })
  t.jev.ask = offline
  expect((await t.request("resolve", "1", forced, B)).replay).toBe(true)
  t.jev.ask = async () => passing()
  await t.tick()
  expect(t.current().revision).toBe(2)
  expect([...t.messages.values()].filter((text) => text.includes(revised))).toHaveLength(2)
  await expect(t.report({ round: old.round, question: "obsolete" })).rejects.toThrow("Obsolete")
  await t.report({ question: "second" })
  await expect(t.request("resolve", "1", answer, B)).rejects.toThrow("Stale")
  t.jev.ask = offline
  await t.request("resolve", "1", {
    ref: t.current().intervention!.ref, decision: "retry", basis: "operational",
    retry: "true",
  }, B)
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
  const answer = { ref, decision, basis, retry: "true" }
  await expect(t.request("resolve", "1", answer, worker)).rejects.toThrow("workspace root")
  await expect(t.request("resolve", "1", { ...answer, ref: "int_old" })).rejects.toThrow("Stale")
  await t.request("resolve", "1", answer, B)
  const accepted = t.current()
  await expect(t.request("resolve", "1", { ...answer, decision: "Start over" })).rejects.toThrow("Stale")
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
  await t.request("resolve", "1", {
    ref: t.current().intervention!.ref,
    authorized: "inspect",
    basis: "checked Git",
    decision: "retry",
    retry: "true",
  })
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
    objective: { id: 1, title: t.create.title, summary },
    primary: t.primary, previous: t.base, commit,
  }])
})

test("integration survives subscription cleanup, restart and ambiguous wake admission", async () => {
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
  expect(t.wakes).toEqual([])
  t.restart()
  await t.request("ack", "1", { shown: "already shown" }, other)
  t.sessions.root = async id => id !== B
  t.sessions.status = status
  const send = t.sessions.send
  const injected: string[] = []
  const sending = Promise.withResolvers<void>()
  const fail = Promise.withResolvers<void>()
  t.sessions.send = async (...args) => {
    await send(...args)
    injected.push(await t.request("context", "", {}, args[0]))
    sending.resolve()
    await fail.promise
    throw new OpenCodeUnavailable("lost receipt")
  }
  const first = t.tick()
  await sending.promise
  await t.tick()
  fail.resolve()
  await first
  expect(t.wakes.map(w => w.session)).toEqual([A])
  expect(t.wakes[0]).toMatchObject({ resume: true, delivery: "queue" })
  expect(injected[0]).toContain('objective="1" type="integrated"')
  expect(injected[0]).not.toContain("private summary")
  expect(await t.request("context", "", {}, other)).toBe("")
  t.restart()
  t.sessions.root = async () => true
  t.sessions.send = send
  await t.tick()
  expect(t.wakes.filter(w => w.session === A)).toEqual([t.wakes[0], t.wakes[0]])
  expect(t.wakes.filter(w => w.session === B)).toHaveLength(1)
  expect(new Set(t.wakes.map(w => w.message)).size).toBe(2)
  // No plugin receipt (e.g. lookup timed out): retain context without waking again.
  t.restart()
  await t.tick()
  expect(t.wakes).toHaveLength(3)
  expect(await t.request("context", "", {}, B)).toContain('type="integrated"')
})

test("a retry can inject later events without waking twice or consuming a later batch", async () => {
  const t = await fixture()
  await t.request("create", "", { ...t.create, request: "second" })
  await t.tick()
  await t.report({ question: "first" })
  const send = t.sessions.send
  t.sessions.send = async (...args) => {
    await send(...args)
    throw new OpenCodeUnavailable("offline")
  }
  await t.tick()
  expect(t.wakes).toHaveLength(1)
  const second = t.api.engine.store.get(2)!
  await t.request("report", "2", { round: second.round, question: "second" }, second.worker)
  t.restart()
  t.sessions.send = send
  await t.tick()
  expect(t.wakes).toEqual([t.wakes[0], t.wakes[0]])
  const text = await t.request("context")
  expect(text).toContain('objective="1" type="blocked"')
  expect(text).toContain('objective="2" type="blocked"')
  const received = [...text.matchAll(/event id="(\d+)"/g)].at(-1)![1]
  await t.request("context", "", { received })
  t.restart()
  await t.tick()
  expect(t.wakes).toHaveLength(2)
  expect(await t.request("context")).not.toContain("<event ")
  expect(await t.request("context")).toContain("Blocked 1")
})

test("one idle turn sees distinct blocking episodes, without backfilling late followers", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ question: "private question" })
  await t.request("show", "1", { follow: "true" }, B)
  const { ref } = t.current().intervention!
  await t.request("resolve", "1", { ref, decision: "retry", basis: "operational", retry: "true" })
  const status = t.sessions.status
  t.sessions.status = async id => ({ ...await status(id), pending: id === A })
  await t.tick()
  expect(t.wakes).toEqual([])
  await t.report({ question: "private question" })
  t.restart()
  t.sessions.status = status
  await Promise.all([t.tick(), t.tick()])
  expect(t.wakes.map(w => w.session).sort()).toEqual([A, B])
  const text = await t.request("context")
  expect(text).not.toContain("private question")
  const events = (value: string) => value.match(/<event .*type="blocked"\/>/g) ?? []
  expect(new Set(events(text)).size).toBe(2)
  expect(events(await t.request("context", "", {}, B))).toHaveLength(1)
  await t.request("show", "1", { follow: "true" }, B)
  await t.tick()
  expect(t.wakes).toHaveLength(2)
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
  await t.request("withdraw", "1", { revision: "1", authorized: "cancel" })
  await t.tick()
  expect(t.current()).toBeUndefined()
  expect(existsSync(path)).toBe(true)
  expect(events()).toEqual([])
  expect(t.wakes).toEqual([])
})

test("withdrawing a prerequisite cannot silently start a dependent assignment", async () => {
  const t = await fixture()
  await t.request("create", "", { ...t.create, after: "1", request: "dependent" })
  await t.request("withdraw", "1", { revision: "1", authorized: "cancel" })
  await t.tick()
  expect(t.peers.size).toBe(0)
  expect(t.api.engine.store.get(2)?.intervention?.question).toContain("withdrawn")
})

test("followers see current details; readers can answer without joining the wake list", async () => {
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
  await expect(t.request("create", "", { ...t.create, authorized: "" }, C)).rejects.toThrow("authorized")
  await t.report({ question: "First" })
  t.restart()
  const ref = t.current().intervention!.ref
  expect(await t.request("show", "1", follow, B)).toMatchObject({
    following: true, state: "blocked", intervention: { ref, question: "First" },
  })
  await t.tick()
  expect(t.wakes.map(w => w.session).sort()).toEqual([A, B])
  expect(await t.request("context", "", {}, C)).toBe("")
  expect(await t.request("context", "", {}, B)).toContain(ref)
  const answer = { ref, decision: "Proceed", basis: "Verified", retry: "true" }
  await expect(t.request("resolve", "1", { ...answer, basis: "" }, C)).rejects.toThrow("basis")
  const eligible = t.sessions.root
  t.sessions.root = async id => id === C
  await expect(t.request("resolve", "1", answer, B)).rejects.toThrow("workspace root")
  await t.request("resolve", "1", answer, C)
  t.sessions.root = eligible
  await t.tick()
  await t.report({ question: "Second" })
  const replacement = t.current()
  expect(replacement.intervention!.ref).not.toBe(ref)
  expect(await t.request("context", "", {}, B)).toContain(replacement.intervention!.ref)
  await expect(t.request("resolve", "1", answer, B)).rejects.toThrow("Stale")
  expect(t.current()).toEqual(replacement)
  expect(await t.request("context", "", {}, C)).toBe("")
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
  expect(await t.request("context", "", {}, B)).toBe("")
  expect(t.wakes.map(w => w.session)).toEqual([A])
  const hold = await t.request("hold", "", { reason: "release failed" }, B)
  await t.request("clear-hold", hold.reference, { evidence: "verified" }, B)
  await t.request("ack", "1", { shown: "last reply" }, B)
  t.api.engine.store.db.run("INSERT INTO cleanup VALUES ('old','/shop/main','base','locked')")
  expect((await t.request("retry-cleanup", "old", {}, B)).name).toBe("old")
  expect(await t.request("context", "", {}, B)).toBe("")
})

test("an answer committed during evaluation fences the competing amendment", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ question: "clarify" })
  const ref = t.current().intervention!.ref
  const answer = { request: "answer", ref, decision: "retry", basis: "restored service", retry: "true" }
  t.jev.ask = async () => {
    await t.request("resolve", "1", answer, C)
    return passing()
  }
  await expect(t.request("resolve", "1", {
    ref, decision: "replace", basis: "owner", authorized: "approved", contract: "replacement",
  }, B)).rejects.toThrow("Stale")
  expect(t.current()).toMatchObject({ contract, revision: 1, lastDecision: "retry (restored service)" })
  expect(t.current().intervention).toBeUndefined()
  expect((await t.request("resolve", "1", answer, C)).replay).toBe(true)
  await expect(t.request("resolve", "1", { ...answer, decision: "other" }, C)).rejects.toThrow("reused")
  await expect(t.request("create", "", { ...t.create, title: "other" })).rejects.toThrow("reused")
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
    await t.request("withdraw", "1", { revision: "1", authorized: "cancel this" })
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
  await t.request("resolve", "1", {
    ref,
    decision: "Retry original prompt",
    basis: "API restored",
    retry: "true",
  })
  t.sessions.send = send
  await t.tick()
  expect(t.current().phase).toBe("working")
  expect(t.current().round).toBe(round)
  expect(t.messages.size).toBe(2)
})
