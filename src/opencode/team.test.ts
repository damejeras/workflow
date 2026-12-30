import { test, expect } from "bun:test"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { digest } from "../objectives/evaluate"
import { authorize, pages, teamKey, type Message, type Session, type Sessions } from "./client"
import { delegation } from "./delegate"
import { forwarding, replies } from "./forward"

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
      const s = { ...a, time: {} }
      sessions.set(a.id, s)
      log.set(a.id, [])
      return s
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
  expect(f.prompts).toHaveLength(2)
  expect(f.notices).toHaveLength(1)
  for (const id of f.prompts) {
    expect(f.log.get(id)![0].text!.endsWith(input.objective)).toBeTrue()
    expect(f.notices[0].text).toContain(id)
  }
  expect(f.git("rev-parse", "HEAD")).toBe(f.base)
  expect(f.git("status", "--porcelain")).toBe("")
  expect(readFileSync(join(f.tree, "tracked"), "utf8")).toBe("template")
  writeFileSync(join(f.tree, "extra"), "user edit")
  f.activate()
  expect(await f.execute()).toEqual(a)
  expect(f.prompts).toHaveLength(2)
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
  f.api.prompt = async p => p.sessionID.startsWith("ses_r") ? Promise.reject(Error("interrupted")) : prompt(p)
  await expect(f.execute()).rejects.toThrow("interrupted")
  f.activate()
  f.api.prompt = prompt
  await f.execute()
  expect(f.prompts).toHaveLength(2)
  f.sessions.get(f.prompts[1])!.metadata!.team!.origin = "ses_other"
  await expect(f.execute()).rejects.toThrow("Unexpected session")
})

test("retained history: multiple replies per idle, failures, permissions, restart and original root only", async () => {
  const f = fixture()
  await f.execute()
  const worker = f.prompts[0]
  const reply = (id: string) => ({ id, type: "assistant", finish: "stop", time: { completed: 1 },
    content: [{ type: "reasoning", text: "private" }, { type: "text", text: id }] })
  const records = [reply("question?"), { ...reply("attempt"), retry: {} }, { ...reply("tool"), finish: "tool-calls" },
    { ...reply("summary"), type: "compaction" }, reply("report"), idle,
    { ...idle, id: "empty" }, { ...idle, id: "failure", outcome: "failed" },
    reply("before"), { ...idle, id: "stop", outcome: "interrupted" }]
  expect(replies(records).map(r => r.text)).toEqual(["question?", "report", "Completed without a public reply.",
    "Execution failed.", "before", "Execution interrupted."])
  const transcript = f.log.get(worker)!
  transcript.push(...records)
  const io = { ...f.io, history: async (id: string) => pages<Message>(async cursor => {
    const start = Number(cursor ?? 0)
    return { data: f.log.get(id)!.slice(start, start + 2), cursor: { next: String(start + 2) } }
  }), pending: async (id: string, kind?: string) => id === worker && kind ? [{ id: kind, type: kind }] : [] }
  const updates = forwarding(f.workspace, f.api, io)
  await Promise.all([updates.schedule(worker), updates.recover()])
  await forwarding(f.workspace, f.api, io).recover()
  const sent = f.notices.slice(1)
  expect(sent.map(n => n.metadata.teamUpdate)).toEqual(["question?", "report", "empty", "failure", "before", "stop", "permission", "form"])
  expect(sent.every(n => n.sessionID === origin && n.delivery === "queue" && n.resume && !n.text.includes("private"))).toBeTrue()
  f.sessions.get(origin)!.time.archived = 1
  transcript.push(reply("late"))
  await updates.recover()
  expect(f.notices.length).toBe(9)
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
  await forwarding(f.workspace, f.api, f.io).recover()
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
