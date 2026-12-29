import { join } from "node:path"
import { digest, evaluate } from "../objectives/evaluate"
import { project } from "../project"
import { settings } from "../settings"
import {
  authorize, eligible, history, members, pages, pending, teamKey,
  type Assignment, type Model, type Sessions, type Team,
} from "./client"

type Input = { repository: string; objective: string; force?: boolean }
type Call = { sessionID: string; messageID: string; signal: AbortSignal; codemode?: boolean; automation?: unknown }
type Available = Model & {
  enabled: boolean; status: string; family?: string; variants: { id: string }[]; capabilities: { tools: boolean }
}
export type Catalog = (directory: string) => Promise<{ location: { directory: string }; data: Available[] }>

async function models(catalog: Catalog, directory: string, config: ReturnType<typeof settings>, signal: AbortSignal) {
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
function shape(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false }
}

export function delegation(root: string, session: Sessions, catalog: Catalog,
  io = { evaluate, history, pending }) {
  const active = new Map<string, Promise<Team | { concerns: string[] }>>()
  const notices = new Map<string, { origin: string; text: string; resolve(): void }>()

  function observe(origin: string, messages: { metadata?: Record<string, unknown>; content: unknown }[]) {
    for (const m of messages) {
      const notice = notices.get(String(m.metadata?.teamIntroduction))
      if (!notice || notice.origin !== origin) continue
      const parts = Array.isArray(m.content) ? m.content : [m.content]
      if (parts.some(p => (typeof p === "string" ? p : p?.text)?.includes(notice.text))) notice.resolve()
    }
  }

  async function introduce(origin: string, team: Team, signal: AbortSignal) {
    const id = "msg_" + crypto.randomUUID().replaceAll("-", "")
    const text = `Team ${team.team}\nWorker: ${team.worker}\nReviewer: ${team.reviewer}\nWorktree: ${team.worktree}\nBranch: ${team.branch}`
    const observed = new Promise<void>(resolve => notices.set(id, { origin, text, resolve }))
    const stop = AbortSignal.any([signal, AbortSignal.timeout(60000)])
    try {
      await Promise.race([
        Promise.all([observed, session.synthetic({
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

  async function commission({ repository, objective, force }: Input, origin: string, team: string, signal: AbortSignal) {
    const config = settings(root)
    const checkout = await project(root, repository, team)
    const ids = members(team)
    const { branch, worktree } = checkout
    const result = { team, branch, worktree, ...ids }
    const sessions = await pages(cursor => session.list({ limit: 100, ...(cursor ? { cursor } : { order: "asc" }) }))
    const prior = roles.map(role => sessions.find(s => s.id === ids[role]))
    const previous = prior.find(Boolean)?.metadata?.team
    if (prior.some(Boolean) && (!previous?.identity || previous.team !== team))
      throw new Error("Existing session lacks team identity")
    if (!prior[0] && prior[1]) throw new Error("Missing original worker")
    if (!previous) {
      const concerns = await io.evaluate(objective, config.evaluator, config.jevThreshold)
      if (concerns.length && !force) return { concerns }
      // Reject unavailable or aliased provider models before changing Git.
      // The new location can have its own overrides; check again there.
      await models(catalog, checkout.main, config, signal)
    }
    signal.throwIfAborted()
    const identity = await checkout.prepare(previous)
    const selected = await models(catalog, worktree, config, signal)
    const assignments = roles.map(role => {
      const team: Assignment = {
        ...result, ...identity, origin, role, repository, workspace: root, objectiveHash: digest(objective),
      }
      return { id: ids[role], title: `${repository} ${role}`, agent: "build",
        model: selected[role], location: { directory: worktree }, metadata: { team } }
    })
    function verify(s: typeof prior[number], a: typeof assignments[number]) {
      if (!s || s.id !== a.id || s.parentID || s.fork || s.time.archived != null ||
          s.location.directory !== worktree || s.agent !== a.agent ||
          s.model?.id !== a.model.id || s.model.providerID !== a.model.providerID ||
          (s.model.variant ?? "default") !== (a.model.variant ?? "default") ||
          !Bun.deepEquals(s.metadata?.team, a.metadata.team))
        throw new Error(`Unexpected session ${a.id}`)
    }
    prior.forEach((s, i) => { if (s) verify(s, assignments[i]) })
    const dispatch = []
    for (const [i, a] of assignments.entries()) {
      signal.throwIfAborted()
      if (!prior[i]) {
        if (previous && !dispatch.length) throw new Error("Missing previously assigned session")
        verify(await session.create(a), a)
      }
      const role = roles[i]
      const guidance = await Bun.file(join(import.meta.dir, "../agents", role + ".md")).text()
      const text = `${guidance}\nTeam ${team}. Worker: ${ids.worker}. Reviewer: ${ids.reviewer}. Orchestrator: ${origin}.\nPrimary: ${checkout.main} at ${identity.base}. Branch: ${branch}. Worktree: ${worktree}.\n\nObjective:\n${objective}`
      const id = "msg_" + digest(a.id + ":assignment")
      const inbox = await io.pending(a.id)
      const messages = await io.history(a.id)
      const receipt = [...messages, ...inbox].find(m => m.id === id)
      if (receipt) {
        if (dispatch.length) throw new Error("Missing earlier assignment")
        if (receipt.type !== "user" || (receipt.text ?? receipt.payload?.text) !== text)
          throw new Error("Assignment mismatch")
      } else {
        if (messages.length || inbox.length) throw new Error("Unexpected activity before assignment")
        dispatch.push({ sessionID: a.id, id, text })
      }
    }
    if (!dispatch.length) return result
    await introduce(origin, result, signal)
    await checkout.prepare(identity, dispatch.length === 2)
    for (const prompt of dispatch) {
      signal.throwIfAborted()
      if (!eligible(await session.get({ sessionID: origin }), origin, root)) throw new Error("Origin unavailable")
      const a = assignments.find(a => a.id === prompt.sessionID)!
      verify(await session.get({ sessionID: a.id }), a)
      const sent = await session.prompt({ ...prompt, delivery: "queue" })
      if (sent.id !== prompt.id || sent.sessionID !== a.id || sent.type !== "user" || sent.payload?.text !== prompt.text)
        throw new Error("Invalid assignment receipt")
    }
    return result
  }

  const tool = {
    name: "delegate",
    options: { namespace: "team", codemode: { idempotent: true } },
    description: 'With explicit owner direction delegate plain text or Markdown to an independent pair. Exact repository folder. Use // @options: {"background": true}. Returns after dispatch. Force overrides quality findings only.',
    input: shape({ repository: string, objective: string, force: { type: "boolean" } }, ["repository", "objective"]),
    output: { anyOf: [shape({ team: string, worker: string, reviewer: string, branch: string, worktree: string }),
      shape({ concerns: { type: "array", items: string } })] },
    async execute(input: Input, call: Call) {
      const { sessionID, signal } = call
      const { repository, objective, force } = input
      if (typeof repository !== "string" || typeof objective !== "string" || !objective.trim() ||
          (force !== undefined && typeof force !== "boolean")) throw new Error("Invalid delegation input")
      if (!call.codemode || call.automation || !eligible(await session.get({ sessionID }), sessionID, root))
        throw new Error("Expected independent workspace Code Mode invocation")
      authorize(await io.history(sessionID), call.messageID, await io.pending(sessionID))
      signal.throwIfAborted()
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
