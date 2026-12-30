import { test, expect } from "bun:test"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { digest } from "../objectives/evaluate"
import { authorize, pages, teamKey, type Message, type Session, type Sessions } from "./client"
import { delegation } from "./delegate"
import { answer, review } from "./review"
import { forwarding } from "./forward"

const origin = "ses_root"
const input = { repository: "shop", objective: "  plain text\nkeep trailing whitespace\n" }
const call = { codemode: true, sessionID: origin, messageID: "assistant", signal: new AbortController().signal }
const owner = { type: "user", id: "owner", text: "Delegate" }
const step = { type: "assistant", id: "assistant" }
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
  const tree = join(main, "../team-" + key)
  let turn = 0
  return { api, io, run, git, main, workspace, base, sessions, log, prompts, notices, activate, tree,
    execute: (data = input, id = "call") => {
      const messages = log.get(origin)!
      if (messages.at(-1)?.type === "synthetic") {
        turn++
        messages.push(idle, owner, { ...step, id: "assistant" + turn })
      }
      const invocation = { ...call, id, messageID: messages.at(-1)!.id }
      return current.tool.execute(data, invocation)
    },
    tool: current.tool }
}

test("authority is attached to the invoking assistant and entire input group", () => {
  const check = (messages: Message[], inbox: Message[] = []) => authorize(messages, step.id, inbox)
  check([synthetic, idle, owner, step, idle])
  for (const messages of [[owner, idle, synthetic, step], [owner, synthetic, step], [synthetic, owner, step],
    [owner, step, synthetic], [owner, idle, step, owner], [owner], [step], [owner, owner, step],
    [{ ...owner, metadata: { automation: true } }, step], [{ ...owner, metadata: { sessionOrigin: {} } }, step]])
    expect(() => check(messages)).toThrow()
  expect(() => check([owner, step], [synthetic])).toThrow()
})

test("rejection, screening errors, automation, aliases and same family have no checkout effects", async () => {
  const f = fixture()
  f.io.evaluate = async () => ["quality"]
  expect((await f.execute()).output).toEqual({ concerns: ["quality"] })
  const forced = { ...input, force: true }
  f.io.evaluate = async () => { throw new Error("offline") }
  await expect(f.execute(forced)).rejects.toThrow("offline")
  await expect(f.tool.execute(forced, { ...call, automation: {} })).rejects.toThrow()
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
  const [a, b] = await Promise.all([f.execute(forced), f.execute(forced, "other")])
  expect(a).toEqual(b)
  expect(readFileSync(config, "utf8")).toBe(original)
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

test("preserves unrelated linked checkout at deterministic path and branch", async () => {
  const f = fixture()
  f.git("worktree", "add", "-b", "team/" + f.tree.split("team-").at(-1), f.tree)
  writeFileSync(join(f.tree, "extra"), "unrelated")
  await expect(f.execute()).rejects.toThrow()
  expect(f.sessions.size).toBe(1)
  expect(readFileSync(join(f.tree, "extra"), "utf8")).toBe("unrelated")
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
  expect(sent).toHaveLength(4)
  expect(new Set(sent.map(n => n.metadata.teamUpdate)).size).toBe(4)
  expect(sent.every(n => n.sessionID === origin && n.delivery === "queue" && n.resume)).toBeTrue()
})

test("creation, move and dispatch failures recover only missing steps across restart", async () => {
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
    await f.execute()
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
  for (const s of [w, r]) {
    const original = { ...s }
    for (const change of [{ parentID: undefined }, { model: { id: "other", providerID: "test" } },
      { revert: {} }, { permissions: undefined }, { agent: "plan" }]) {
      Object.assign(s, change)
      await expect(f.execute()).rejects.toThrow()
      Object.assign(s, original, { revert: undefined })
    }
  }
  f.run("git", "-C", f.tree, "switch", "-qc", "other")
  await expect(f.execute()).rejects.toThrow("Checkout")
  expect(f.prompts).toHaveLength(1)
})

async function reviewed() {
  const f = fixture()
  await f.execute()
  const sessionID = f.prompts[0], reviewer = f.sessions.get(sessionID)!.metadata!.team!.reviewer
  const git = (...args: string[]) => f.run("git", "-C", f.tree, ...args)
  git("add", ".")
  git("commit", "-qm", "test change")
  const revision = git("rev-parse", "HEAD")
  const messages = f.log.get(reviewer)!
  const request = { requestID: "round1", evidence: "bun test" }
  const tool = (timeout?: number) => review(f.workspace, f.api, async directory => ({
    location: { directory },
    data: [sessionID, reviewer].map(id => ({
      ...f.sessions.get(id)!.model!, enabled: true, capabilities: { tools: true }, variants: [], status: "active",
    })),
  }), f.io, timeout)
  function finish() {
    const reply = { type: "assistant", id: "decision", finish: "stop", agent: "build",
      model: f.sessions.get(reviewer)!.model, time: { completed: 1 },
      content: [{ type: "text", text: `APPROVED round1 ${revision}\nApproved test change` }] }
    messages.push(reply, idle)
    f.log.get(sessionID)!.push({ ...synthetic, text: reply.content[0].text, time: { created: 2 },
      metadata: { source: "subagent", childID: reviewer, state: "completed" } })
  }
  return { ...f, messages, tool, reviewer, request, finish, invocation: { ...call, codemode: false, sessionID } }
}

test("worker-only review, concurrent request, interrupted wait, retained retry and stale primary", async () => {
  const f = await reviewed()
  const tool = f.tool()
  for (const sessionID of [origin, f.reviewer])
    await expect(tool.execute(f.request, { ...f.invocation, sessionID })).rejects.toThrow()
  expect(tool.options.codemode).toBeFalse()
  await expect(tool.execute(f.request, { ...f.invocation, codemode: true })).rejects.toThrow("direct worker")
  const controller = new AbortController()
  const waitForReviewer = f.api.wait
  f.api.wait = async ({ sessionID }) => {
    expect(sessionID).toBe(f.reviewer)
    controller.abort()
  }
  const wait = tool.execute(f.request, { ...f.invocation, signal: controller.signal })
  await expect(tool.execute(f.request, f.invocation)).rejects.toThrow("already running")
  await expect(wait).rejects.toThrow("interrupted")
  expect(f.messages).toHaveLength(1)
  const blocked = Promise.withResolvers<void>()
  f.api.wait = () => blocked.promise
  await expect(f.tool(250).execute(f.request, f.invocation)).rejects.toThrow("timed out")
  blocked.resolve()
  f.api.wait = waitForReviewer
  f.finish()
  expect((await f.tool().execute(f.request, f.invocation)).output.replyID).toBe("decision")
  await expect(tool.execute({ ...f.request, evidence: "changed" }, f.invocation)).rejects.toThrow("mismatch")
  f.git("commit", "--allow-empty", "-qm", "advance")
  await expect(tool.execute(f.request, f.invocation)).rejects.toThrow("primary")
  expect(f.prompts).toEqual([f.invocation.sessionID, f.reviewer])
})

test("staged revert, missing native result and unrelated notices leave the same request unresolved", async () => {
  const f = await reviewed()
  const w = f.sessions.get(f.invocation.sessionID)!
  const prompt = f.api.prompt
  f.api.prompt = async p => {
    const sent = await prompt(p)
    f.finish()
    f.log.get(w.id)!.pop()
    w.revert = {}
    return sent
  }
  await expect(f.tool().execute(f.request, f.invocation)).rejects.toThrow("revert")
  delete w.revert
  const notice = { ...synthetic, time: { created: 2 }, text: "Unrelated oversight",
    metadata: { source: "subagent", childID: f.reviewer, state: "completed" } }
  f.log.get(w.id)!.push(notice)
  await expect(f.tool(400).execute(f.request, f.invocation)).rejects.toThrow("timed out")
  notice.text = f.messages[1].content![0].text
  const receipt = await f.tool().execute(f.request, f.invocation)
  expect(receipt.output.text).toBeUndefined()
  expect(f.messages.filter(m => m.type === "user")).toHaveLength(1)
  expect(f.prompts).toEqual([w.id, f.reviewer])
})

test("a reviewer shell write invalidates an otherwise successful reply", async () => {
  const f = await reviewed()
  const prompt = f.api.prompt
  f.api.prompt = async p => {
    const sent = await prompt(p)
    f.run("sh", "-c", 'echo dirty > "$1/tracked"', "reviewer", f.tree)
    f.finish()
    return sent
  }
  await expect(f.tool().execute(f.request, f.invocation)).rejects.toThrow("Dirty team checkout")
  expect(f.prompts).toEqual([f.invocation.sessionID, f.reviewer])
})

test("queued request survives lost response without resending; stale primary during review fails", async () => {
  const f = await reviewed()
  const prompt = f.api.prompt
  f.api.prompt = async p => {
    const sent = await prompt(p)
    f.messages.pop()
    f.io.pending = async id => id === f.reviewer ? [sent] : []
    throw Error("response lost")
  }
  await expect(f.tool().execute(f.request, f.invocation)).rejects.toThrow("response lost")
  const pending = f.io.pending
  f.io.pending = async id => {
    const inbox = await pending(id)
    if (id === f.reviewer) {
      f.messages.push(...inbox)
      f.finish()
      f.git("commit", "--allow-empty", "-qm", "advance")
    }
    return inbox
  }
  await expect(f.tool().execute(f.request, f.invocation)).rejects.toThrow("primary")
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

test("failed, empty, wrong model, unrelated, superseded and missing answers cannot satisfy a request", () => {
  const model = { providerID: "test", id: "review" }
  const reply = { ...step, model, agent: "build", finish: "stop", time: { completed: 1 },
    content: [{ type: "text", text: "answer" }] }
  const read = (...records: Message[]) => answer([owner, ...records], owner.id, model)
  expect(read(reply)).toBeUndefined()
  const streaming = { ...reply, finish: undefined, time: {} }
  expect(read(streaming, idle)).toBeUndefined()
  expect(read(reply, { ...owner, id: "oversight" }, streaming, idle)).toBeUndefined()
  for (const type of ["synthetic", "compaction", "skill", "system"]) {
    const tool = { ...step, finish: "tool-calls", content: [{ type: "tool" }] }
    expect(read(tool, { ...synthetic, type }, reply, idle)?.reply).toEqual(reply)
  }
  for (const patch of [{ error: {} }, { retry: {} }, { content: [] }, { finish: "error" }, { model: undefined }])
    expect(() => read({ ...reply, ...patch }, idle)).toThrow()
  expect(() => read(reply, { ...idle, outcome: "failed" })).toThrow()
  expect(() => read({ ...owner, id: "oversight" }, reply, idle)).toThrow()
  expect(() => read(reply, idle, { ...owner, text: "Independent review request: two" })).toThrow()
  expect(read(reply, idle, { ...owner, id: "later" }, { ...reply, id: "other" }, idle)?.reply.id).toBe(step.id)
  expect(read(reply, { ...owner, id: "oversight" }, { ...reply, id: "other" }, idle)?.reply.id).toBe(step.id)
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
