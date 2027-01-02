import { test, expect } from "bun:test"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { project } from "../project"
import { digest } from "../objectives/evaluate"
import { pages, teamKey, type Message, type Session, type Sessions } from "./client"
import { delegation } from "./delegate"
import { review } from "./review"
import { forwarding } from "./forward"

const origin = "ses_root"
const input = { repository: "shop", title: "Correct historical deal payouts", objective: "  plain text\nkeep trailing whitespace\n" }
const call = { codemode: true, sessionID: origin, messageID: "assistant", signal: new AbortController().signal }
const owner = { type: "user", id: "owner", text: "Delegate" }
const step = { type: "assistant", id: "assistant", agent: "build" }
const synthetic = { type: "synthetic", id: "update", text: "Delegate another" }
const idle = { type: "idle", id: "end", outcome: "succeeded" }

function fixture() {
  const workspace = mkdtempSync(join(process.env.TMPDIR!, "workspace-"))
  function run(...cmd: string[]) {
    const proc = Bun.spawnSync(cmd, { cwd: workspace, env: { ...process.env } })
    if (proc.exitCode) throw new Error(proc.stderr.toString())
    return proc.stdout.toString().trim()
  }
  const main = join(workspace, "repositories/shop/main")
  const git = (...args: string[]) => run("git", "-C", main, ...args)
  run("git", "init", "-qb", "main", main)
  writeFileSync(join(main, "tracked"), "primary")
  git("add", "tracked")
  git("commit", "-qm", "base")
  const base = git("rev-parse", "HEAD")
  mkdirSync(join(workspace, "config"))
  mkdirSync(join(workspace, "templates/shop"), { recursive: true })
  writeFileSync(join(workspace, "templates/shop/tracked"), "template")
  writeFileSync(join(workspace, "templates/shop/extra"), "new")
  const sessions = new Map<string, Session>()
  sessions.set(origin, { id: origin, time: {}, location: { directory: workspace } })
  const log = new Map<string, Message[]>([[origin, [owner, step]]])
  const prompts: string[] = []
  const notices: Parameters<Sessions["synthetic"]>[0][] = []
  let current: ReturnType<typeof delegation>
  const api: Sessions = {
    async list() { return { data: [...sessions.values()], cursor: {} } },
    async get({ sessionID }) { return sessions.get(sessionID)! },
    async create(a) {
      expect(sessions.has(a.id)).toBeFalse()
      const s = { ...a, location: sessions.get(a.parentID)!.location, time: {} }
      sessions.set(a.id, s)
      log.set(a.id, [])
      return s
    },
    async wait() {},
    async move({ sessionID, directory }) {
      const s = sessions.get(sessionID)!
      const previous = { location: s.location }
      s.location = { directory }
      log.get(sessionID)!.push({ type: "location-switched", id: "move", previous, location: s.location })
    },
    async prompt(p) {
      expect(notices[0].metadata.teamIntroduction).toBeTruthy()
      prompts.push(p.sessionID)
      log.get(p.sessionID)!.push({ ...p, type: "user" })
      return { ...p, type: "user", payload: { text: p.text } }
    },
    async synthetic(n) {
      notices.push(n)
      log.get(n.sessionID)!.push({ ...n, type: "synthetic" })
      current.observe(n.sessionID, [{ metadata: n.metadata, content: n.text }])
    },
  }
  const io = {
    async evaluate(): Promise<string[]> { return [] },
    async history(id: string) { return log.get(id)! },
    async pending(id: string, kind?: string): Promise<Message[]> { return [] },
  }
  let loads = 0
  function activate() {
    current = delegation(workspace, api, async directory => ({
      location: { directory },
      data: [["openai", "gpt-6.3-astra"], ["claude-agent", "claude-opus-5-5"]]
        .slice(0, loads++).map(([providerID, id]) => ({
          providerID, id, enabled: true, capabilities: { tools: true }, variants: [], status: "active",
        })),
    }), io)
  }
  activate()
  const key = teamKey(workspace, origin, "shop", digest(input.objective))
  const tree = join(main, "../team-correct-historical-deal-payouts")
  return { api, io, run, git, main, workspace, base, key, sessions, log, prompts, notices, activate, tree,
    execute: (data = input) => current.tool.execute(data, { sessionID: origin, signal: call.signal }),
    tool: current.tool }
}

test("titles label both children and Git without becoming assignment identity", async () => {
  for (const repository of ["garden", "Garden"]) {
    const f = fixture()
    const folder = join(f.workspace, "repositories", repository)
    renameSync(join(f.main, ".."), folder)
    const data = { ...input, repository }
    const first = await f.execute(data)
    const worktree = join(folder, "team-correct-historical-deal-payouts")
    const key = teamKey(f.workspace, origin, repository, digest(input.objective))
    expect(first.output).toEqual({ worker: "ses_w" + key, reviewer: "ses_r" + key, worktree })
    const git = (...args: string[]) => f.run("git", "-C", worktree, ...args)
    expect(git("branch", "--show-current")).toBe("team/correct-historical-deal-payouts")
    writeFileSync(join(worktree, "tracked"), "work in progress")
    const refs = git("show-ref")
    await expect(f.execute({ ...data, objective: "Another objective" })).rejects.toThrow(worktree)
    f.activate()
    expect(await f.execute({ ...data, title: "Something else" })).toEqual(first)
    expect(f.sessions.size).toBe(3)
    for (const s of [...f.sessions.values()].slice(1)) {
      expect(s.title).toBe(`${repository}: Correct historical deal payouts (${s.agent})`)
      expect(s.location.directory).toBe(worktree)
    }
    expect(f.prompts).toHaveLength(1)
    expect(f.notices).toHaveLength(1)
    expect(git("show-ref")).toBe(refs)
    expect(readFileSync(join(worktree, "tracked"), "utf8")).toBe("work in progress")
    f.run("git", "-C", join(folder, "main"), "worktree", "remove", "--force", worktree)
    f.run("git", "-C", join(folder, "main"), "branch", "-d", "team/correct-historical-deal-payouts")
    await expect(f.execute({ ...data, objective: "Another objective" })).rejects.toThrow("more specific")
    expect(existsSync(worktree)).toBeFalse()
  }
})

test("missing and unsafe titles stop before screening or creation", async () => {
  const f = fixture()
  f.io.evaluate = async () => { throw Error("unexpected screening") }
  for (const title of [undefined, "", "   ", "...", "../escape", "a\nb", "a\u202eb", "a".repeat(61)])
    await expect(f.execute({ ...input, title: title! })).rejects.toThrow("title")
  expect(f.sessions.size).toBe(1)
  expect(readdirSync(join(f.main, ".."))).toEqual(["main"])
  expect(f.git("branch", "--list")).toBe("* main")
})

// Seed the pre-title worker at the point before its first move.
async function legacyWorker(f: ReturnType<typeof fixture>) {
  const checkout = await project(f.workspace, input.repository, f.key)
  const { worktree, branch } = checkout
  const worker = "ses_w" + f.key, reviewer = "ses_r" + f.key
  await f.api.create({
    id: worker, parentID: origin, agent: "worker", title: "shop worker",
    permissions: [{ action: "edit", resource: "*.git", effect: "deny" }],
    model: { providerID: "openai", id: "gpt-6.3-astra" },
    metadata: { team: {
      ...await checkout.prepare(), team: f.key, worker, reviewer, branch, worktree,
      origin, role: "worker", repository: input.repository, workspace: f.workspace,
      objectiveHash: digest(input.objective), workerModel: "openai/gpt-6.3-astra",
      reviewerModel: "claude-agent/claude-opus-5-5",
    } },
  })
  f.tree = worktree
}

test("retry after an error needs no new owner message or empty inbox", async () => {
  const f = fixture()
  f.io.evaluate = async () => { throw new Error("offline") }
  await expect(f.execute()).rejects.toThrow("offline")
  f.log.get(origin)!.push(idle, synthetic)
  f.io.pending = async id => id === origin ? [{ ...synthetic, id: "queued" }] : []
  f.io.evaluate = async () => []
  await f.execute()
  expect(f.prompts).toHaveLength(1)
})

test("project agent can delegate, retry and complete review without a caller transcript", async () => {
  const f = await reviewed(true)
  await f.execute()
  expect(f.prompts).toHaveLength(1)
  expect((await f.submit()).kind).toBe("approve")
  const io = { ...f.io, pending: async (id: string, kind?: string) =>
    id === f.reviewer && kind === "form" ? [synthetic] : [] }
  await forwarding(f.workspace, f.api, io, f.main).recover()
  expect(f.notices.at(-1)?.metadata.teamUpdate).toBe(synthetic.id)
})

test("rejection, screening errors, aliases and same family have no checkout effects", async () => {
  const f = fixture()
  f.io.evaluate = async () => ["quality"]
  expect((await f.execute()).output).toEqual({ concerns: ["quality"] })
  const forced = { ...input, force: true }
  f.io.evaluate = async () => { throw new Error("offline") }
  await expect(f.execute(forced)).rejects.toThrow("offline")
  symlinkSync("shop", join(f.workspace, "repositories/alias"))
  for (const repository of ["", ".", "..", "shop/main", "/shop", "alias", "missing"])
    await expect(f.execute({ ...forced, repository })).rejects.toThrow()
  await expect(f.execute({ ...forced, objective: "  " })).rejects.toThrow()
  writeFileSync(join(f.workspace, "config/workflow.json"), '{"reviewer":"other/gpt-test"}')
  await expect(f.execute(forced)).rejects.toThrow("different model families")
  expect(f.sessions.size).toBe(1)
  expect(readdirSync(join(f.main, ".."))).toEqual(["main"])
})

test("cold selection, forced concerns, concurrent calls, retry and template preservation", async () => {
  const f = fixture()
  const config = join(f.main, ".git/config")
  const original = readFileSync(config, "utf8")
  const create = f.api.create
  f.api.create = async a => {
    expect(readFileSync(join(f.tree, "tracked"), "utf8")).toBe("template")
    return create(a)
  }
  f.io.evaluate = async () => ["quality"]
  const forced = { ...input, force: true }
  const [a, b] = await Promise.all([f.execute(forced), f.execute(forced)])
  expect(a).toEqual(b)
  const [worker, reviewer] = [...f.sessions.keys()].slice(1)
  expect(a.output).toEqual({ worker, reviewer, worktree: f.tree })
  expect(f.notices[0].text).toBe(`shop: ${input.title}\nWorker: ${worker}\nReviewer: ${reviewer}\nWorktree: ${f.tree}`)
  expect(readFileSync(config, "utf8")).toBe(original)
  expect(existsSync(join(f.workspace, ".team-" + f.key + ".json"))).toBeFalse()
  expect(existsSync(join(f.workspace, "opencode.json"))).toBeFalse()
  expect(f.prompts).toHaveLength(1)
  expect(f.notices).toHaveLength(1)
  for (const id of f.prompts) {
    expect(f.log.get(id)!.at(-1)!.text!.endsWith(input.objective)).toBeTrue()
    expect(f.notices[0].text).toContain(id)
  }
  expect(f.git("rev-parse", "HEAD")).toBe(f.base)
  expect(f.git("status", "--porcelain")).toBe("")
  expect(readFileSync(join(f.tree, "tracked"), "utf8")).toBe("template")
  writeFileSync(join(f.tree, "extra"), "user edit")
  f.activate()
  expect(await f.execute()).toEqual(a)
  expect(f.prompts).toHaveLength(1)
  expect(readFileSync(join(f.tree, "extra"), "utf8")).toBe("user edit")
  renameSync(f.tree, f.tree + "-saved")
  cpSync(f.tree + "-saved", f.tree, { recursive: true })
  await expect(f.execute()).rejects.toThrow("Checkout")
})

test("without a worker, identify existing paths and branches before screening", async () => {
  const f = fixture()
  f.io.evaluate = async () => ["quality"]
  mkdirSync(f.tree)
  await expect(f.execute()).rejects.toThrow(f.tree)
  expect(readdirSync(f.tree)).toEqual([])
  renameSync(f.tree, f.tree + "-saved")
  const branch = "team/correct-historical-deal-payouts"
  f.git("branch", branch)
  await expect(f.execute()).rejects.toThrow(branch)
  expect(existsSync(f.tree)).toBeFalse()
  expect(f.git("rev-parse", branch)).toBe(f.base)
  f.git("branch", "-d", branch)
  f.git("worktree", "add", "--detach", f.tree)
  renameSync(f.tree, f.tree + "-moved")
  await expect(f.execute()).rejects.toThrow(f.tree)
  expect(existsSync(f.tree)).toBeFalse()
  expect(f.sessions.size).toBe(1)
})

test("only explicit retry repairs a partial pair and dispatch; refuses changed metadata", async () => {
  const f = fixture()
  const create = f.api.create, prompt = f.api.prompt
  f.api.create = async a => a.id.startsWith("ses_r") ? Promise.reject(Error("interrupted")) : create(a)
  await expect(f.execute()).rejects.toThrow("interrupted")
  f.api.create = create
  f.activate()
  await forwarding(f.workspace, f.api, f.io).recover()
  expect(f.sessions.size).toBe(2)
  expect(f.prompts).toHaveLength(0)
  f.api.prompt = async p => p.sessionID.startsWith("ses_w") ? Promise.reject(Error("interrupted")) : prompt(p)
  await expect(f.execute()).rejects.toThrow("interrupted")
  f.activate()
  f.api.prompt = prompt
  await f.execute()
  expect(f.prompts).toHaveLength(1)
  ;[...f.sessions.values()].at(-1)!.metadata!.team!.origin = "ses_other"
  await expect(f.execute()).rejects.toThrow("Unexpected session")
})

test("permission and form notices from both children survive concurrent events and restart", async () => {
  const f = fixture()
  await f.execute()
  const children = [...f.sessions.keys()].slice(1)
  const io = { ...f.io, pending: async (id: string, kind?: string) =>
    children.includes(id) && kind ? [{ id: id + kind, type: kind }] : [] }
  const updates = forwarding(f.workspace, f.api, io)
  await Promise.all([...children.map(updates.schedule), updates.recover()])
  await forwarding(f.workspace, f.api, io).recover()
  const sent = f.notices.slice(1)
  for (const n of sent) expect(n.text).toContain(f.sessions.get(n.metadata.child)!.title!)
  expect(sent).toHaveLength(4)
  expect(new Set(sent.map(n => n.metadata.teamUpdate)).size).toBe(4)
  expect(sent.every(n => n.sessionID === origin && n.delivery === "queue" && n.resume)).toBeTrue()
})

test("retry accepts the exact prior introduction and rejects a changed branch before dispatch", async () => {
  const f = fixture()
  await legacyWorker(f)
  const prompt = f.api.prompt
  f.api.prompt = async () => { throw Error("offline") }
  await expect(f.execute()).rejects.toThrow("offline")
  const [worker, reviewer] = [...f.sessions.keys()].slice(1)
  const { team, branch } = f.sessions.get(worker)!.metadata!.team!
  const prior = f.log.get(origin)!.at(-1)!
  const legacy = `Team ${team}\nWorker: ${worker}\nReviewer: ${reviewer}\nWorktree: ${f.tree}\nBranch: ${branch}`
  expect(prior.id).toBe("msg_" + digest(team + ":introduction"))
  f.activate()
  f.api.prompt = prompt
  prior.text = legacy + "-wrong"
  await expect(f.execute()).rejects.toThrow("Conflicting introduction")
  prior.text = legacy
  expect((await f.execute()).output).toEqual({ worker, reviewer, worktree: f.tree })
  expect(f.notices).toHaveLength(1)
  expect(f.prompts).toEqual([worker])
})

test("restart stops at an orphan checkout but resumes missing steps with a worker", async () => {
  for (const stage of ["create", "move", "moved", "dispatch", "sent"]) {
    const f = fixture()
    const { create, move, prompt } = f.api
    const fail = () => { throw Error("offline") }
    if (stage === "create") f.api.create = fail
    if (stage === "move") f.api.move = fail
    if (stage === "moved") f.api.move = async p => { await move(p); fail() }
    if (stage === "dispatch") f.api.prompt = fail
    if (stage === "sent") f.api.prompt = async p => { await prompt(p); return fail() }
    await expect(f.execute()).rejects.toThrow("offline")
    writeFileSync(join(f.tree, "extra"), "preserve")
    f.activate()
    Object.assign(f.api, { create, move, prompt })
    if (stage === "create") {
      const refs = f.git("show-ref")
      await expect(f.execute()).rejects.toThrow(f.tree)
      expect(f.sessions.size).toBe(1)
      expect(f.git("show-ref")).toBe(refs)
      expect(readFileSync(join(f.tree, "extra"), "utf8")).toBe("preserve")
      continue
    }
    await f.execute({ ...input, title: "Changed title" })
    expect([...f.sessions.values()].at(-1)?.title).toBe(`shop: ${input.title} (reviewer)`)
    expect(f.sessions.size).toBe(3)
    expect(f.prompts).toHaveLength(1)
    expect(f.notices).toHaveLength(1)
    expect(f.log.get(f.prompts[0])!.filter(m => m.type === "location-switched")).toHaveLength(1)
    expect(readFileSync(join(f.tree, "extra"), "utf8")).toBe("preserve")
  }
})

test("rejects peer, model override, staged revert and conflicting branch without dispatch", async () => {
  const f = fixture()
  await f.execute()
  const w = f.sessions.get(f.prompts[0])!
  const r = f.sessions.get(w.metadata!.team!.reviewer)!
  expect(w.agent).toBe("worker")
  expect(r.agent).toBe("reviewer")
  for (const s of [w, r]) {
    const original = { ...s }
    for (const change of [{ metadata: undefined }, { parentID: undefined }, { model: { id: "other", providerID: "test" } },
      { revert: {} }, { permissions: undefined }, { agent: "build" }, { agent: s === w ? "reviewer" : "worker" }]) {
      Object.assign(s, change)
      await expect(f.execute()).rejects.toThrow()
      Object.assign(s, original, { revert: undefined })
    }
  }
  f.run("git", "-C", f.tree, "switch", "-qc", "other")
  await expect(f.execute()).rejects.toThrow("Checkout")
  expect(f.prompts).toHaveLength(1)
})

async function reviewed(nested = false, legacy = false) {
  const f = fixture()
  if (legacy) await legacyWorker(f)
  if (nested) {
    Object.assign(f.sessions.get(origin)!, { agent: "build", parentID: "ses_parent", location: { directory: f.main } })
    f.log.set(origin, [])
  }
  await f.execute()
  const sessionID = f.prompts[0], reviewer = f.sessions.get(sessionID)!.metadata!.team!.reviewer
  const git = (...args: string[]) => f.run("git", "-C", f.tree, ...args)
  git("add", ".")
  git("commit", "-qm", "test change")
  const revision = git("rev-parse", "HEAD")
  const messages = f.log.get(reviewer)!
  const request = { kind: "request" }
  const tool = (timeout = 3000) => review(f.workspace, f.api, async directory => ({
    location: { directory },
    data: [sessionID, reviewer].map(id => ({
      ...f.sessions.get(id)!.model!, enabled: true, capabilities: { tools: true }, variants: [], status: "active",
    })),
  }), f.io, timeout)
  const pair = tool()
  const invocation = { ...call, codemode: false, sessionID }
  const peer = { ...invocation, sessionID: reviewer }
  const model = f.sessions.get(reviewer)!.model
  function reply(text = "Review finished"): Message {
    return { type: "assistant", id: crypto.randomUUID(), finish: "stop", agent: "reviewer",
      model, time: { completed: Date.now() }, content: [{ type: "text", text }] }
  }
  async function respond(input: Parameters<typeof pair.feedback.execute>[0] = { kind: "approve" }) {
    const message = reply()
    const { content } = await pair.feedback.execute(input, { ...peer, messageID: message.id })
    const action = { ...message, finish: "tool-calls", content: [
      { type: "tool", name: "feedback", state: { status: "completed", input, content: [{ text: content }] } },
    ] }
    messages.push(action)
    return action
  }
  function finish(text = "Review finished") {
    messages.push(reply(text), idle)
    f.log.get(sessionID)!.push({ ...synthetic, text, time: { created: Date.now() },
      metadata: { source: "subagent", childID: reviewer, state: "completed" } })
  }
  f.api.wait = async () => { await respond(); finish() }
  const submit = async (data: Parameters<typeof pair.feedback.execute>[0] = request) =>
    JSON.parse((await pair.feedback.execute(data, invocation)).content)
  return { ...f, gitTree: git, revision, messages, tool, pair, reviewer, request, finish, invocation, peer, reply, respond, submit }
}

test("child prompts omit routing labels and session IDs; approval retains exact attribution", async () => {
  const f = await reviewed()
  const a = f.sessions.get(f.invocation.sessionID)!.metadata!.team!
  const answer = await f.submit()
  expect(f.prompts).toEqual([a.worker, a.reviewer])
  for (const id of f.prompts) {
    const text = f.log.get(id)!.find(m => m.type === "user")!.text!
    for (const sessionID of [origin, a.worker, a.reviewer]) expect(text).not.toContain(sessionID)
    expect(text).not.toMatch(/\bteam(?: id)?[ :"=]/i)
    expect(text).not.toContain(a.team)
    if (id === a.worker)
      expect(text).toBe(`Worker assignment: Primary: ${f.main} at ${f.base}.\n\nObjective:\n${input.objective}`)
  }
  expect(answer).toMatchObject({ kind: "approve", author: a.reviewer, replyID: f.messages[1].id,
    sourceID: f.messages[1].id, candidate: { primary: f.base, revision: f.revision, message: "test change\n" } })
  expect(answer.round).toBe(JSON.parse(f.messages[0].text!.split("request: ")[1]).round)
})

test("exact legacy assignment survives restart and review; modified receipts fail", async () => {
  const f = await reviewed(false, true)
  expect(f.tree).toBe(join(f.main, "../team-" + f.key))
  expect(f.gitTree("branch", "--show-current")).toBe("team/" + f.key)
  expect(f.sessions.get(f.reviewer)?.title).toBe("shop reviewer")
  f.io.pending = async (id, kind) => id === f.reviewer && kind === "form" ? [synthetic] : []
  await forwarding(f.workspace, f.api, f.io).recover()
  expect(f.notices.at(-1)).toMatchObject({ sessionID: origin, metadata: { teamUpdate: synthetic.id } })
  const a = f.sessions.get(f.invocation.sessionID)!.metadata!.team!
  const record = join(f.workspace, ".team-" + f.key + ".json")
  writeFileSync(record, "unreadable legacy data")
  const peer = f.sessions.get(a.reviewer)!.metadata!.team!
  peer.identity = "other"
  await expect(f.tool().context(a.worker)).rejects.toThrow("Team identity mismatch")
  await expect(f.submit()).rejects.toThrow("Team identity mismatch")
  peer.identity = a.identity
  const source = f.log.get(a.worker)!.find(m => m.type === "user")!
  const legacy = `Worker assignment: Team ${a.team}. Worker: ${a.worker}. Reviewer: ${a.reviewer}. Orchestrator: ${origin}.\nPrimary: ${f.main} at ${f.base}. Branch: ${a.branch}. Worktree: ${a.worktree}.\n\nObjective:\n${input.objective}`
  expect(source.id).toBe("msg_" + digest(a.worker + ":assignment"))
  const current = source.text!
  source.text = legacy
  f.activate()
  await f.execute()
  expect(f.prompts).toHaveLength(1)
  expect(await f.tool().context(a.reviewer)).toContain(input.objective)
  expect((await f.submit()).kind).toBe("approve")
  expect(readFileSync(record, "utf8")).toBe("unreadable legacy data")
  for (const text of [legacy.replace(origin, "ses_other"), legacy + "!", current.replace(f.base, "other")]) {
    source.text = text
    await expect(f.execute()).rejects.toThrow("Prompt mismatch")
    await expect(f.submit()).rejects.toThrow(/Prompt mismatch|Missing worker assignment/)
  }
  expect(f.prompts).toHaveLength(2)
})

test("legacy review requires the assigned author and exact receipt, and retains detail threads", async () => {
  const f = await reviewed()
  const a = f.invocation.sessionID
  const value = { kind: "request", author: a, sourceID: "previous", round: "legacy",
    candidate: { primary: f.base, revision: f.revision, message: "test change\n" },
    timestamp: Date.now(), details: [{ id: "prior", body: "checks" }] }
  function legacy(author: string) {
    const text = "Independent review request: " + JSON.stringify({ ...value, author })
    return { type: "user", text, id: "msg_" + digest(f.reviewer + text) }
  }
  for (const bad of [legacy(origin), { ...legacy(a), text: legacy(a).text + " " }]) {
    f.messages.push(bad)
    await expect(f.respond()).rejects.toThrow("unanswered")
    f.messages.pop()
  }
  f.messages.push(legacy(a))
  await expect(f.submit()).rejects.toThrow("pending")
  const action = await f.respond()
  expect(JSON.parse(action.content[0].state.content[0].text).round).toBe("legacy")
  f.finish()
  expect((await f.submit({ kind: "discuss", details: [{ to: "prior", body: "updated" }] })).kind).toBe("approve")
})

test("successful plain blocker returns unapproved without waiting for native delivery or retrying", async () => {
  const f = await reviewed()
  f.api.wait = async () => { f.messages.push(f.reply("blocked"), idle) }
  const answer = await f.submit()
  expect(answer).toEqual({ kind: "unapproved", round: JSON.parse(f.messages[0].text!.split("request: ")[1]).round })
  expect(f.prompts).toEqual([f.invocation.sessionID, f.reviewer])
  expect(f.notices).toHaveLength(1)
  expect(f.pair).not.toHaveProperty("idle")
  expect(f.pair).not.toHaveProperty("hand")
})

test("modified review text invalidates both the open round and the worker receipt", async () => {
  const f = await reviewed()
  f.api.wait = async () => {
    f.messages[0].text += " "
    await expect(f.respond()).rejects.toThrow("unanswered")
    f.finish()
  }
  await expect(f.submit()).rejects.toThrow("Prompt mismatch")
})

test("direct roles, standalone oversight and dirty tree", async () => {
  const f = await reviewed()
  const { feedback } = f.pair
  expect(feedback.options.codemode).toBeFalse()
  for (const c of [call, { ...f.invocation, sessionID: origin }, { ...f.invocation, codemode: true },
      { ...f.invocation, automation: {} }]) {
    await expect(feedback.execute(f.request, c)).rejects.toThrow()
  }
  for (const kind of ["approve", "changes", "other"]) await expect(f.submit({ kind })).rejects.toThrow("role")
  await expect(feedback.execute(f.request, f.peer)).rejects.toThrow("role")
  f.messages.push(owner)
  await expect(f.respond()).rejects.toThrow("unanswered")
  writeFileSync(join(f.tree, "tracked"), "dirty")
  await expect(f.submit()).rejects.toThrow("Dirty")
  expect(f.notices).toHaveLength(1)
  expect(f.prompts).toHaveLength(1)
})

test("queued oversight before an answer leaves feedback owed and permits a decision or blocker", async () => {
  const f = await reviewed()
  const question = { ...owner, text: "Which checks ran?", metadata: { sessionOrigin: { sessionID: origin } } }
  for (const kind of ["changes", "approve", "unapproved"]) {
    f.api.wait = async () => {
      f.messages.push(f.reply("Still reviewing"), question, f.reply("APPROVED in prose only"))
      if (kind !== "unapproved") {
        await f.respond({ kind, details: [{ body: "checked" }] })
        await expect(f.respond()).rejects.toThrow("unanswered")
      }
      f.finish()
    }
    const answer = await f.submit()
    expect(answer.kind).toBe(kind)
    if (kind === "unapproved") {
      const sent = f.messages.findLast(m => m.text?.startsWith("Independent review request:"))!
      expect(answer).toEqual({ kind, round: JSON.parse(sent.text!.split("request: ")[1]).round })
    } else expect(answer.replyID).toBe(answer.sourceID)
  }
})

test("validates details in submitted tree and retained threads; resubmits after edits", async () => {
  const f = await reviewed()
  const body = "finding"
  const discuss = { kind: "discuss" }
  for (const data of [discuss, { ...discuss, details: [] }, ...[
    { body: "" }, { body, to: "other-team" }, { body, at: "tracked", to: "other" },
    ...["missing", "tracked:0", "tracked:2", "tracked:1-0", "tracked:1-2", "../tracked", ".git", "*",
      "tracked:1x", "/tracked", "tracked:1:1"].map(at => ({ body, at })),
  ].map(d => ({ ...discuss, details: [d] }))]) await expect(f.submit(data)).rejects.toThrow()
  expect(f.prompts).toHaveLength(1)
  f.api.wait = async () => {
    for (const kind of ["changes", "discuss"]) await expect(f.respond({ kind })).rejects.toThrow("Details")
    const sent = JSON.parse(f.messages[0].text!.split("request: ")[1])
    expect(sent.details[1].excerpt).toBe("1: template")
    await f.respond({ kind: "changes", details: [{ body, to: sent.details[0].id }] })
    await expect(f.respond()).rejects.toThrow("unanswered")
    f.finish()
  }
  const first = await f.submit({ kind: "request", details: [{ body }, { at: "tracked:1", body }] })
  expect(first.kind).toBe("changes")
  const detail = first.details[0]
  expect(detail.id).not.toBe(detail.to)
  f.api.wait = async () => {
    await f.respond({ ...discuss, details: [{ body, at: "tracked" }] })
    f.finish()
  }
  const second = await f.submit({ ...discuss, details: [{ body, to: detail.id }] })
  expect(second.kind).toBe("discuss")
  expect(second.candidate).toEqual(first.candidate)
  writeFileSync(join(f.tree, "tracked"), "first\nsecond\nthird\n")
  f.gitTree("commit", "-qam", "revised\n\nmessage body", "--amend")
  f.api.wait = async () => {
    await f.respond({ kind: "approve", details: [{ at: "tracked:2-3", body: "fixed" }] })
    f.finish()
  }
  const approved = await f.submit()
  expect(approved.kind).toBe("approve")
  expect(approved.candidate).toEqual({ revision: f.gitTree("rev-parse", "HEAD"), primary: f.base,
    message: "revised\n\nmessage body\n" })
  expect(approved.details[0].excerpt).toBe("2: second\n3: third")
  expect(approved.candidate.revision).not.toBe(first.candidate.revision)
  f.gitTree("reset", "--hard", f.base)
  f.api.wait = async () => { await f.respond(); f.finish() }
  expect((await f.submit()).candidate).toEqual({ primary: f.base, revision: f.base, unchanged: true })
})

test("interruption and timeout leave no replay; explicit new round after reviewer ends", async () => {
  const f = await reviewed()
  const controller = new AbortController()
  const normal = f.api.wait
  f.api.wait = async ({ sessionID }) => {
    expect(sessionID).toBe(f.reviewer)
    controller.abort()
  }
  const wait = f.pair.feedback.execute(f.request, { ...f.invocation, signal: controller.signal })
  await expect(f.submit()).rejects.toThrow("already running")
  await expect(wait).rejects.toThrow("interrupted")
  await expect(f.submit()).rejects.toThrow("pending")
  expect(f.messages).toHaveLength(1)
  f.messages.push({ ...idle, outcome: "interrupted" })
  expect(f.prompts).toHaveLength(2)
  expect(f.notices).toHaveLength(1)
  const blocked = Promise.withResolvers<void>()
  f.api.wait = () => blocked.promise
  await expect(f.tool(500).feedback.execute(f.request, f.invocation)).rejects.toThrow("timed out")
  expect(f.prompts).toHaveLength(3)
  blocked.resolve()
  f.finish("blocked")
  expect(f.notices).toHaveLength(1)
  f.api.wait = normal
  expect((await f.submit()).kind).toBe("approve")
  expect(new Set(f.messages.filter(m => m.type === "user").map(m => m.id)).size).toBe(3)
})

test("failed, interrupted, prose, wrong attribution, conflicting candidate and unrelated answers fail closed", async () => {
  const f = await reviewed()
  for (const fault of ["failed", "interrupted", "prose", "model", "agent", "error", "retry", "message", "oversight", "tool"]) {
    f.api.wait = async () => {
      if (fault === "oversight") f.messages.push(owner)
      else if (fault !== "prose") {
        const action: Message = await f.respond()
        if (fault === "model") action.model = undefined
        if (fault === "agent") action.agent = "worker"
        if (fault === "error" || fault === "retry") action[fault] = {}
        if (fault === "message") {
          const output = action.content![0].state!.content![0]
          output.text = output.text!.replace("test change", "wrong")
        }
        if (fault === "tool") action.content![0].state!.status = "error"
      }
      f.finish(`APPROVED ${f.revision}`)
      if (["failed", "interrupted"].includes(fault)) f.messages[f.messages.length - 1] = { ...idle, outcome: fault }
    }
    if (fault === "prose" || fault === "oversight") expect((await f.submit()).kind).toBe("unapproved")
    else await expect(f.submit()).rejects.toThrow(/failed|feedback/)
  }
})

test("staged revert, missing native result, dirty tree, changed revision or primary invalidate approval", async () => {
  const f = await reviewed()
  const worker = f.sessions.get(f.invocation.sessionID)!
  const normal = f.api.wait
  f.api.wait = async p => { await normal(p); worker.revert = {} }
  await expect(f.submit()).rejects.toThrow("revert")
  delete worker.revert
  f.api.wait = async p => { await normal(p); f.log.get(worker.id)!.at(-1)!.text = "Unrelated oversight" }
  await expect(f.tool(600).feedback.execute(f.request, f.invocation)).rejects.toThrow("timed out")
  f.api.wait = async p => { await normal(p); writeFileSync(join(f.tree, "tracked"), "dirty") }
  await expect(f.submit()).rejects.toThrow("Dirty")
  f.gitTree("restore", "tracked")
  f.api.wait = async p => { await normal(p); f.gitTree("commit", "--amend", "-qm", "changed") }
  await expect(f.submit()).rejects.toThrow("Stale")
  f.api.wait = async p => { await normal(p); f.git("commit", "--allow-empty", "-qm", "advance") }
  await expect(f.submit()).rejects.toThrow("primary")
})

test("queued request survives lost response without automatic resubmission", async () => {
  const f = await reviewed()
  const prompt = f.api.prompt
  f.api.prompt = async p => {
    const sent = await prompt(p)
    f.messages.pop()
    f.io.pending = async id => id === f.reviewer ? [sent] : []
    throw Error("response lost")
  }
  await expect(f.submit()).rejects.toThrow("response lost")
  await expect(f.submit()).rejects.toThrow("pending")
  expect(f.prompts).toHaveLength(2)
})

test("pagination preserves prompt boundaries and detects repeated cursors", async () => {
  const records = [owner, step, idle]
  expect(await pages<Message>(async cursor => {
    const start = Number(cursor ?? 0)
    return { data: records.slice(start, start + 1), cursor: { next: String(start + 1) } }
  })).toEqual(records)
  await expect(pages(async () => ({ data: records, cursor: { next: "same" } }))).rejects.toThrow("cursor")
})

test("manual upgrade preserves legacy state, unrelated hooks, ignored config and projects", async () => {
  const f = fixture()
  f.git("config", "core.hooksPath", "local-hooks")
  f.git("config", "hook.local.command", "touch hook-ran")
  f.git("config", "hook.local.event", "post-checkout")
  const legacy = " '" + join(f.workspace, "src/hooks/post-checkout") + "'"
  f.git("config", "hook.workflow-templates.command", legacy)
  f.git("config", "hook.workflow-templates.event", "post-checkout")
  for (const file of ["objectives/active/old.md", "config/hooks.ts", "state/workflow.sqlite"]) {
    const path = join(f.workspace, file)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, "preserve")
  }
  const file = join(f.workspace, "opencode.jsonc")
  const source = '{\n// keep this\n"plugins":["./src/opencode","other"],"model":"a/b"\n}'
  writeFileSync(file, source)
  await expect(f.execute()).rejects.toThrow("config/README.md#upgrade")
  expect(f.sessions.size).toBe(1)
  expect(existsSync(f.tree)).toBeFalse()
  expect(f.git("branch", "--list")).toBe("* main")
  expect(readFileSync(file, "utf8")).toBe(source)
  const updated = source.replace('"./src/opencode",', "")
  writeFileSync(file, updated)
  f.git("config", "--local", "--fixed-value", "--unset", "hook.workflow-templates.command", legacy)
  f.git("config", "--local", "--fixed-value", "--unset", "hook.workflow-templates.event", "post-checkout")
  await f.execute()
  expect(existsSync(join(f.tree, "hook-ran"))).toBeTrue()
  expect(f.git("config", "--local", "--list")).not.toContain("workflow-templates")
  expect(readFileSync(file, "utf8")).toBe(updated)
  expect(f.git("config", "core.hooksPath")).toBe("local-hooks")
  expect(f.git("rev-parse", "HEAD")).toBe(f.base)
  for (const file of ["objectives/active/old.md", "config/hooks.ts", "state/workflow.sqlite"])
    expect(readFileSync(join(f.workspace, file), "utf8")).toBe("preserve")
})

test("interruption before observed introduction leaves unprompted sessions; passive fallback", async () => {
  const f = fixture()
  const send = f.api.synthetic
  const stop = new AbortController()
  f.api.synthetic = async () => { stop.abort() }
  await expect(f.tool.execute(input, { ...call, signal: stop.signal })).rejects.toThrow()
  expect(f.prompts).toHaveLength(0)
  expect(f.sessions.size).toBe(3)
  f.api.synthetic = send
  f.activate()
  await f.execute()
  const worker = f.prompts[0]
  f.log.set(origin, [owner, step])
  f.log.get(worker)!.push(idle)
  await forwarding(f.workspace, f.api, { ...f.io, pending: async (id, kind) =>
    id === worker && kind ? [synthetic] : [] }).recover()
  expect(f.notices.at(-1)?.resume).toBeFalse()
})

test("templates respect project boundaries, links, conflicts, dotfiles and README scope", async () => {
  const f = fixture()
  const templates = join(f.workspace, "templates/shop")
  for (const name of ["docs", ".GiT", "linked", "tracked-dir"]) mkdirSync(join(templates, name))
  for (const file of ["README.md", "docs/README.md", ".env", ".GiT/data", "linked/data", "tracked-dir/data", "dir"])
    writeFileSync(join(templates, file), "copy")
  symlinkSync("tracked", join(templates, "alias"))
  symlinkSync(f.main, join(f.main, "linked"))
  writeFileSync(join(f.main, "tracked-dir"), "file")
  mkdirSync(join(f.main, "dir"))
  writeFileSync(join(f.main, "dir/file"), "keep")
  f.git("add", ".")
  f.git("commit", "-qm", "conflicts")
  await f.execute()
  for (const file of ["README.md", ".GiT", "alias"])
    expect(readdirSync(f.tree)).not.toContain(file)
  for (const file of ["docs/README.md", ".env"])
    expect(readFileSync(join(f.tree, file), "utf8")).toBe("copy")
  expect(readFileSync(join(f.tree, "tracked-dir"), "utf8")).toBe("file")
  expect(readFileSync(join(f.tree, "dir/file"), "utf8")).toBe("keep")
  expect(f.git("status", "--porcelain")).toBe("")
  expect(f.run("git", "-C", f.tree, "diff", "--cached", "--name-only")).toBe("")
})

test("missing template set does not use another project's files", async () => {
  const f = fixture()
  renameSync(join(f.workspace, "templates/shop"), join(f.workspace, "templates/other"))
  await f.execute()
  expect(readFileSync(join(f.tree, "tracked"), "utf8")).toBe("primary")
})
