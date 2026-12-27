import { afterEach, expect, spyOn, test } from "bun:test"
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { OpenCodeUnavailable } from "../opencode/client"
import { Store } from "../storage/store"
import { Service } from "./service"
import { Coordinator, type Sessions } from "./reconcile"
import { gitProject } from "../delivery/git"
import { token } from "../objectives/objective"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const contract = "## Desired state\n\nExactly one charge for repeated checkout."
const A = "ses_anna",
  B = "ses_bill"

function git(path: string, ...args: string[]) {
  const cmd = Bun.spawnSync(["git", ...args], { cwd: path })
  if (cmd.exitCode) throw new Error(cmd.stderr.toString())
  return cmd.stdout.toString().trim()
}

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workflow-test-"))
  roots.push(root)
  const primary = join(root, "worktrees/main")
  git(root, "init", "-q", "-b", "main", primary)
  git(primary, "config", "user.email", "test@example.invalid")
  git(primary, "config", "user.name", "Test")
  git(primary, "commit", "-qm", "init", "--allow-empty")
  const base = git(primary, "rev-parse", "HEAD")
  const config = {
    worker: "a/gpt",
    reviewer: "b/opus",
    evaluator: "t/j",
    check: ["git", "diff", "--exit-code"],
    pollSeconds: 10,
    idleSeconds: 10,
  }
  const peers = new Set<string>()
  const messages = new Map<string, string>()
  const sessions: Sessions = {
    async root(id) {
      return [A, B].includes(id)
    },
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
  const service = () =>
    new Service(
      new Coordinator(root, new Store(database), config, gitProject(root), sessions),
      async () => [],
    )
  let api = service()
  function request(action: string, target = "", args: Record<string, string> = {}, session = A) {
    return api.handle({ action, target, session, args: { request: token(), ...args } })
  }
  for (const session of [A, B]) await request("attach", "", { authorized: "owner" }, session)
  await request("evaluate", "", { contract })
  const create = { request: "first", title: "Order retries", contract, authorized: "owner" }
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

function recordIntegrations(root: string) {
  const log = join(root, "events")
  mkdirSync(join(root, "workflow"))
  copyFileSync(join(import.meta.dir, "../hooks.ts"), join(root, "workflow/hooks.ts"))
  writeFileSync(join(root, "hooks.ts"), `
    import { appendFileSync } from "node:fs"
    import { defineHooks } from "./workflow/hooks"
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
  const file = join(t.root, "hooks.ts")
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
      const worker = join(t.root, "worktrees", o.name)
      const marker = join(t.root, "unsafe")
      writeFileSync(join(worker, "hooks.ts"), `await Bun.write(${JSON.stringify(marker)}, "${id}")`)
      git(worker, "add", "hooks.ts")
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

test("creation is evaluated, idempotent and survives closure without keeping the contract", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await expect(
    t.request("create", "", { ...t.create, request: "second", contract: "other" }),
  ).rejects.toThrow("evaluate")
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
  t.restart()
  expect(existsSync(path("active"))).toBe(false)
  expect(t.api.engine.store.list()).toHaveLength(0)
  expect((await t.request("create", "", t.create)).replay).toBe(true)
  expect((await t.request("report", "1", approved, worker)).replay).toBe(true)
  expect(await t.request("context", "", {}, B)).toContain("accounts pending")
  await t.request("ack", "1", { shown: "user acknowledged" }, B)
  expect(await t.request("context")).toBe("")
  const next = await t.request("create", "", { ...t.create, request: "second" })
  expect(next.id).toBe(2)
  expect(events()).toEqual([])
})

test("ownership survives restart, rejects A→B→A, and a new contract fences old approval", async () => {
  const t = await fixture()
  await t.tick()
  const old = t.current()
  await t.report({ question: "Should a failed checkout count?", recommendation: "No" })
  expect(await t.request("context", "", {}, B)).toContain("Blocked 1")
  const { ref } = await t.request("acquire", "1", { ref: t.current().intervention!.ref })
  t.restart()
  expect(t.current().intervention?.handler).toBe(A)
  await expect(t.request("takeover", "1", { ref }, B)).rejects.toThrow("authorized")
  const b = await t.request("takeover", "1", { ref, authorized: "take over" }, B)
  const again = await t.request("takeover", "1", { ref: b.ref, authorized: "take back" })
  await expect(t.request("release", "1", { ref })).rejects.toThrow("Stale")
  const revised = contract + "\nFailed checkouts do not count."
  const answer = {
    ref: again.ref,
    contract: revised,
    decision: "Exclude failures",
    basis: "owner answer",
    authorized: "yes",
    takeover: "true",
  }
  await expect(t.request("resolve", "1", answer, B)).rejects.toThrow("evaluate")
  expect(t.current().intervention?.ref).toBe(again.ref)
  const offline = new Service(t.api.engine, async () => {
    throw new Error("offline")
  })
  await expect(
    offline.handle({ action: "evaluate", target: "", session: B, args: { contract: revised } }),
  ).rejects.toThrow("offline")
  t.restart()
  await t.request("evaluate", "", { contract: revised }, B)
  await t.request("resolve", "1", answer, B)
  await t.tick()
  expect(t.current().revision).toBe(2)
  expect([...t.messages.values()].filter((text) => text.includes(revised))).toHaveLength(2)
  await expect(t.report({ round: old.round, question: "obsolete" })).rejects.toThrow("Obsolete")
  await t.report({ question: "second" })
  await expect(t.request("resolve", "1", answer, B)).rejects.toThrow("Stale")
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
  const age = () => t.api.engine.store.save({ ...t.current(), updated: 0 })
  age()
  await t.tick()
  age()
  await t.tick()
  age()
  await t.tick()
  expect(t.current().intervention?.question).toContain("idle")
})

test("release holds survive restart and landing recovers after Git succeeded before closure", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await t.tick()
  const worker = join(t.root, "worktrees", t.current().name)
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
  const engine = t.api.engine
  const land = engine.git.land
  engine.git.land = async (...args) => {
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
    takeover: "true",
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

test("a moved primary requires the original pair to reassess without losing local commits", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await t.tick()
  const o = t.current()
  const path = join(t.root, "worktrees", o.name)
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
})

test("withdrawing a prerequisite cannot silently start a dependent assignment", async () => {
  const t = await fixture()
  await t.request("create", "", { ...t.create, after: "1", request: "dependent" })
  await t.request("withdraw", "1", { revision: "1", authorized: "cancel" })
  await t.tick()
  expect(t.peers.size).toBe(0)
  expect(t.api.engine.store.get(2)?.intervention?.question).toContain("withdrawn")
})

test("simultaneous claimants and different retries cannot rewrite a recorded decision", async () => {
  const t = await fixture()
  await t.tick()
  await t.report({ question: "clarify" })
  const ref = t.current().intervention!.ref
  const responses = await Promise.allSettled(
    [A, B].map((s) => t.request("acquire", "1", { ref, request: "claim" }, s)),
  )
  expect(responses.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  await expect(t.request("create", "", { ...t.create, title: "other" })).rejects.toThrow("reused")
  const intervention = t.current().intervention!
  const resolution = {
    request: "answer",
    ref: intervention.ref,
    decision: "retry",
    basis: "restored service",
    retry: "true",
  }
  await t.request("resolve", "1", resolution, intervention.handler)
  expect((await t.request("resolve", "1", resolution, intervention.handler)).replay).toBe(true)
  expect(t.current().intervention).toBeUndefined()
})

test("an unsuccessful check returns the change to its pair; only the landed assignment is discarded", async () => {
  const t = await fixture()
  const events = recordIntegrations(t.root)
  await t.tick()
  const o = t.current()
  const path = join(t.root, "worktrees", o.name)
  git(path, "commit", "-qm", "test", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  const report = { approved: "true", base: t.base, commit, evidence: "e", account: "changed" }
  t.api.engine.config.check = ["false"]
  await t.report(report)
  await t.tick()
  await t.tick()
  expect(git(t.primary, "rev-parse", "HEAD")).toBe(t.base)
  expect(t.current().round).not.toBe(o.round)
  expect(t.current().reviewer).toBe(o.reviewer)
  expect(events()).toEqual([])
  t.api.engine.config.check = ["true"]
  await t.report(report)
  await t.tick()
  expect(t.current()).toBeUndefined()
  const other = join(t.root, "worktrees", "other")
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
  expect((await t.request("list")).cleanup[0].error).toContain("locked")
  await t.request("ack", "1", { shown: "user acknowledged" })
  t.restart()
  git(t.primary, "worktree", "unlock", path)
  await t.request("retry-cleanup", o.name)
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
  const path = join(t.root, "worktrees", t.current().name)
  git(path, "commit", "-qm", "will cancel", "--allow-empty")
  const commit = git(path, "rev-parse", "HEAD")
  await t.report({ approved: "true", base: t.base, commit, evidence: "e", account: "changed" })
  const engine = t.api.engine
  const verify = engine.git.verify
  engine.git.verify = async (...args) => {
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
  const { ref } = await t.request("acquire", "1", { ref: t.current().intervention!.ref })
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
