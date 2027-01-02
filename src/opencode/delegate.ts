import { join } from "node:path"
import { digest, evaluate } from "../objectives/evaluate"
import { project, slug } from "../project"
import { settings } from "../settings"
import {
  history, members, pages, pending, sessionTitle, teamKey, teamName,
  type Message, type Session, type Assignment, type Model, type Sessions,
} from "./client"

type Dispatch = Pick<Assignment, "worker" | "reviewer" | "worktree">
type Input = { repository: string; title: string; objective: string; force?: boolean }
type Available = Model & {
  enabled: boolean; status: string; family?: string; variants: { id: string }[]; capabilities: { tools: boolean }
}
export type Catalog = (directory: string) => Promise<{ location: { directory: string }; data: Available[] }>

export async function models(catalog: Catalog, directory: string, config: ReturnType<typeof settings>, signal: AbortSignal) {
  // A new location may initially expose only the first provider. Retry the
  // read as a unit so the two selections always share a catalog snapshot.
  for (const delay of [0, 200, 500, 1000, 2000, 4000]) {
    if (delay) await Bun.sleep(delay)
    signal.throwIfAborted()
    const result = await catalog(directory)
    if (result.location.directory !== directory) throw new Error("Wrong model catalog location")
    function select(name: string) {
      const [ref, variant] = name.split("#")
      const m = result.data.find(m => `${m.providerID}/${m.id}` === ref)
      if (!m?.enabled || m.status === "deprecated" || !m.capabilities.tools ||
          (variant && variant !== "default" && !m.variants.some(v => v.id === variant))) return
      return { model: { id: m.id, providerID: m.providerID, variant }, family: m.family }
    }
    const w = select(config.worker), r = select(config.reviewer)
    if (w && r) {
      if (w.family && w.family.toLowerCase() === r.family?.toLowerCase()) throw new Error("Use different model families")
      return { worker: w.model, reviewer: r.model }
    }
  }
  throw new Error("Configured tool models unavailable")
}

const roles = ["worker", "reviewer"] as const
const string = { type: "string", minLength: 1 }
export function shape(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false }
}

// Preserve project rules and prevent direct edits to the worktree link.
function permissions(role: Assignment["role"]) {
  return [{ action: "edit", resource: role === "reviewer" ? "*" : "*.git", effect: "deny" }]
}

export function verify(s: Session, a: Assignment, model: Model, directory = a.worktree) {
  if (!s || s.id !== a[a.role] || s.parentID !== (a.role === "worker" ? a.origin : a.worker) ||
      s.fork || s.revert || s.time.archived != null || s.location.directory !== directory ||
      s.agent !== a.role || !Bun.deepEquals(s.permissions, permissions(a.role)) || !sameModel(s.model, model) ||
      !Bun.deepEquals(s.metadata?.team, a))
    throw new Error(`Unexpected session ${a[a.role]}`)
}

export function sameModel(actual: Model | undefined, expected: Model) {
  return actual?.id === expected.id && actual.providerID === expected.providerID &&
    (actual.variant ?? "default") === (expected.variant ?? "default")
}

function assignment(a: Assignment, objective: string, legacy = false) {
  const main = join(a.workspace, "repositories", a.repository, "main")
  const ids = legacy ? `Team ${a.team}. Worker: ${a.worker}. Reviewer: ${a.reviewer}. Orchestrator: ${a.origin}.\n` : ""
  const paths = legacy ? ` Branch: ${a.branch}. Worktree: ${a.worktree}.` : ""
  const text = `Worker assignment: ${ids}Primary: ${main} at ${a.base}.${paths}\n\nObjective:\n${objective}`
  return { sessionID: a.worker, id: "msg_" + digest(a.worker + ":assignment"), text }
}

// On retry accept only the two exact assignment formats. New sends still
// require a receipt matching the prompt actually sent.
export function assignmentReceipt(messages: Message[], a: Assignment, objective: string) {
  return receipt(messages, assignment(a, objective), assignment(a, objective, true).text)
}

export function receipt(messages: Message[], prompt: { id: string; text: string }, legacy?: string) {
  const match = messages.find(m => m.id === prompt.id)
  const text = match?.text ?? match?.payload?.text
  if (match && (match.type !== "user" || (text !== prompt.text && (!legacy || text !== legacy))))
    throw new Error("Prompt mismatch")
  return match
}

export async function send(session: Sessions, prompt: { sessionID: string; id: string; text: string }) {
  const sent = await session.prompt({ ...prompt, delivery: "queue" })
  if (sent.sessionID !== prompt.sessionID || !receipt([sent], prompt))
    throw new Error("Invalid prompt receipt")
}

export function delegation(root: string, session: Sessions, catalog: Catalog,
  io = { evaluate, history, pending }) {
  const active = new Map<string, Promise<Dispatch | { concerns: string[] }>>()
  const notices = new Map<string, { origin: string; text: string; resolve(): void }>()

  function observe(origin: string, messages: { metadata?: Record<string, unknown>; content: unknown }[]) {
    for (const m of messages) {
      const notice = notices.get(String(m.metadata?.teamIntroduction))
      if (!notice || notice.origin !== origin) continue
      const parts = Array.isArray(m.content) ? m.content : [m.content]
      if (parts.some(p => (typeof p === "string" ? p : p?.text)?.includes(notice.text))) notice.resolve()
    }
  }

  async function introduce(origin: string, team: Assignment, signal: AbortSignal) {
    const id = "msg_" + digest(team.team + ":introduction")
    const details = `Worker: ${team.worker}\nReviewer: ${team.reviewer}\nWorktree: ${team.worktree}`
    const text = team.title ? `${teamName(team)}\n${details}` : details
    const legacy = `Team ${team.team}\n${details}\nBranch: ${team.branch}`
    const matches = (value?: string) => value === text || (!team.title && value === legacy)
    const inbox = await io.pending(origin)
    const prior = (await io.history(origin)).find(m => m.id === id)
    if (prior) {
      if (prior.type !== "synthetic" || prior.metadata?.teamIntroduction !== id || !matches(prior.text))
        throw new Error("Conflicting introduction")
      return
    }
    const queued = inbox.find(m => m.id === id)
    if (queued && (queued.type !== "synthetic" || queued.payload?.metadata?.teamIntroduction !== id ||
        !matches(queued.payload.text))) throw new Error("Conflicting introduction")
    const observed = new Promise<void>(resolve => notices.set(id, { origin, text: queued?.payload?.text ?? text, resolve }))
    const stop = AbortSignal.any([signal, AbortSignal.timeout(60000)])
    try {
      await Promise.race([
        Promise.all([observed, queued || session.synthetic({
          sessionID: origin, id, text, description: text, metadata: { teamIntroduction: id },
        })]),
        new Promise((_, reject) => {
          stop.throwIfAborted()
          stop.addEventListener("abort", () => reject(new Error("Team introduction interrupted or expired")), { once: true })
        }),
      ])
    } finally {
      notices.delete(id)
    }
  }

  async function commission({ repository, title, objective, force }: Input, origin: string, team: string, signal: AbortSignal) {
    const config = settings(root)
    const ids = members(team)
    const sessions = await pages(cursor => session.list({ limit: 100, ...(cursor ? { cursor } : { order: "asc" }) }))
    const prior = roles.map(role => sessions.find(s => s.id === ids[role]))
    const [worker, reviewer] = prior
    const previous = worker?.metadata?.team
    if (worker && (!previous?.identity || !previous.base)) throw new Error("Missing worker assignment metadata")
    const original = previous ? previous.title : title
    const checkout = await project(root, repository, team, original)
    const { branch, worktree } = checkout
    const result = { ...ids, worktree }
    if (!worker) {
      if (reviewer) throw new Error("Missing original worker")
      if (sessions.some(s => s.metadata?.team?.worktree === worktree))
        throw new Error(`Another assignment uses ${worktree}. Choose a more specific title.`)
      await checkout.available()
      const concerns = await io.evaluate(objective, config.evaluator, config.jevThreshold)
      if (concerns.length && !force) return { concerns }
      await models(catalog, checkout.main, config, signal)
    }
    signal.throwIfAborted()
    const identity = await checkout.prepare(previous)
    const a: Assignment = {
      ...result, team, branch, ...identity, origin, role: "worker", repository, workspace: root,
      ...(original === undefined ? {} : { title: original }),
      objectiveHash: digest(objective), workerModel: config.worker, reviewerModel: config.reviewer,
    }
    const selected = await models(catalog, worktree, config, signal)
    const r: Assignment = { ...a, role: "reviewer" }
    const prompt = assignment(a, objective)
    const start = (await session.get({ sessionID: origin })).location.directory
    const unmoved = worker?.location.directory === start
    if (worker) verify(worker, a, selected.worker, unmoved ? start : worktree)
    if (reviewer) verify(reviewer, r, selected.reviewer)
    async function activity(id: string) {
      return [...await io.pending(id), ...await io.history(id)]
    }
    async function beforeAssignment() {
      const messages = await activity(a.worker)
      if (assignmentReceipt(messages, a, objective)) return false
      if (messages.length !== 1 || messages[0].type !== "location-switched" ||
          messages[0].location?.directory !== worktree || messages[0].previous?.location.directory !== start)
        throw new Error("Unexpected activity before assignment")
      return true
    }
    if (worker && unmoved) {
      if (reviewer || (await activity(a.worker)).length) throw new Error("Unexpected activity before move")
    } else if (worker && !await beforeAssignment()) {
      if (!reviewer) throw new Error("Incomplete dispatched team")
      return result
    }
    if (reviewer && (await activity(a.reviewer)).length)
      throw new Error("Unexpected reviewer activity before assignment")
    await checkout.prepare(a, true)
    async function create(member: Assignment, parentID: string, directory: string) {
      signal.throwIfAborted()
      const role = member.role
      const s = await session.create({
        id: member[role], parentID, title: sessionTitle(member), agent: role,
        model: selected[role], permissions: permissions(role), metadata: { team: member },
      })
      verify(s, member, selected[role], directory)
    }
    if (!worker) await create(a, origin, start)
    if (!worker || unmoved) {
      signal.throwIfAborted()
      await session.move({ sessionID: a.worker, directory: worktree })
      verify(await session.get({ sessionID: a.worker }), a, selected.worker)
    }
    if (!reviewer) await create(r, a.worker, worktree)
    await introduce(origin, a, signal)
    await checkout.prepare(a, true)
    for (const member of [a, r])
      verify(await session.get({ sessionID: member[member.role] }), member, selected[member.role])
    if (!await beforeAssignment()) return result
    if ((await activity(a.reviewer)).length) throw new Error("Unexpected reviewer activity before assignment")
    signal.throwIfAborted()
    await send(session, prompt)
    return result
  }

  const tool = {
    name: "delegate",
    options: { namespace: "team", codemode: { idempotent: true } },
    description: 'With explicit owner direction delegate plain text or Markdown to an independent pair. Exact repository folder. Choose a short task title yourself (up to 60 characters, use English words). Use // @options: {"background": true}. Returns after dispatch. Force overrides quality findings only.',
    input: shape({
      repository: string, title: { ...string, maxLength: 60 }, objective: string, force: { type: "boolean" },
    }, ["repository", "title", "objective"]),
    output: { anyOf: [shape({ worker: string, reviewer: string, worktree: string }),
      shape({ concerns: { type: "array", items: string } })] },
    async execute(input: Input, call: { sessionID: string; signal: AbortSignal }) {
      const { sessionID, signal } = call
      const { repository, objective, force } = input
      if (typeof repository !== "string" || typeof objective !== "string" || !objective.trim() ||
          (force !== undefined && typeof force !== "boolean")) throw new Error("Invalid delegation input")
      signal.throwIfAborted()
      if (!slug(input.title)) throw new Error("Choose a short title with ASCII words or numbers (up to 60 characters)")
      const key = teamKey(root, sessionID, repository, digest(objective))
      const current = active.get(key)
      if (current) return { output: await current }
      const promise = commission(input, sessionID, key, signal)
      active.set(key, promise)
      try {
        return { output: await promise }
      } finally {
        active.delete(key)
      }
    },
  }
  return { tool, observe }
}
