import { join } from "node:path"
import { digest } from "../objectives/evaluate"
import { project } from "../project"
import { settings } from "../settings"
import { history, members, pending, teamKey, type Assignment, type Message, type Model, type Sessions } from "./client"
import { assignmentReceipt, models, receipt, sameModel, send, shape, verify, type Catalog } from "./delegate"

type Checkout = Awaited<ReturnType<typeof project>>
type Candidate = Awaited<ReturnType<Checkout["candidate"]>>
type Detail = { body: string; at?: string; to?: string }
type Call = { sessionID: string; messageID: string; signal: AbortSignal; codemode?: boolean; automation?: unknown }
type Input = { kind: string; details?: Detail[] }
type Feedback = {
  kind: string; sourceID: string; round: string; candidate: Candidate; author: string; timestamp: number
  details: (Detail & { id: string; excerpt?: string })[]
}
const string = { type: "string", minLength: 1 }
const prefix = "Independent review request: "
const options = { codemode: false }
const result = (value: unknown) => ({ content: JSON.stringify(value) })
const current = (ms: Message[]) => ms.slice(ms.findLastIndex(m => m.type === "idle") + 1)

// Bind the worker to the receipt rather than putting its ID in the text.
function reviewID(a: Assignment, text: string) {
  return "msg_" + digest(JSON.stringify([a.worker, a.reviewer, text]))
}

function submission(m: Message, a: Assignment): Feedback | undefined {
  if (m.type !== "user" || !m.text?.startsWith(prefix)) return
  const legacy = m.id === "msg_" + digest(a.reviewer + m.text)
  if (!legacy && m.id !== reviewID(a, m.text)) return
  const value = JSON.parse(m.text.slice(prefix.length))
  if (legacy) return value.author === a.worker ? value : undefined
  if (!("author" in value)) return { ...value, author: a.worker }
}

function reviewPending(turn: Message[], inbox: Message[], a: Assignment) {
  return turn.some(m => submission(m, a)) || inbox.some(m => m.payload?.text?.startsWith(prefix))
}

// Only completed direct tool calls in the assigned session can speak for it.
// Model context may have been compacted; always use the retained transcript.
function calls(messages: Message[], model: Model, role: Assignment["role"]) {
  return messages.flatMap(m => {
    if (m.type !== "assistant" || m.agent !== role || !sameModel(m.model, model) ||
        m.error || m.retry || !m.time?.completed || m.finish !== "tool-calls") return []
    return (m.content ?? []).flatMap(p => {
      if (p.type !== "tool" || p.state?.status !== "completed" ||
          (p.name !== "feedback" && p.name !== "raise_hand")) return []
      const raw = p.state.content?.[0]?.text
      if (!raw) return []
      const value = JSON.parse(raw)
      return [{ message: m, name: p.name, value, input: p.state.input }]
    })
  })
}

// Oversight can arrive at any premature stop. Only a submission starts a
// round; ordinary user messages neither answer nor supersede it.
function openRound(turn: Message[], a: Assignment, model: Model) {
  const start = turn.findLastIndex(m => submission(m, a))
  if (start < 0) return
  const sent = submission(turn[start], a)!
  const actions = calls(turn.slice(start), model, "reviewer")
  if (actions.some(c => c.name === "feedback" && c.value.round === sent.round)) return
  return sent
}

function priorDetails(messages: Message[], a: Assignment, model: Model) {
  const ids = new Set<string>()
  for (const m of messages) {
    const sent = submission(m, a)
    if (sent) for (const d of sent.details) ids.add(d.id)
  }
  for (const c of calls(messages, model, "reviewer"))
    if (c.name === "feedback" && c.value.author === a.reviewer)
      for (const d of c.value.details) ids.add(d.id)
  return ids
}

async function prepare(input: Input, call: Call, round: string, candidate: Candidate,
  checkout: Checkout, prior: Set<string>): Promise<Feedback> {
  const { kind, details = [] } = input
  if (!Array.isArray(details) || (!details.length && !["request", "approve"].includes(kind)))
    throw Error("Details required")
  const checked: Feedback["details"] = []
  for (const d of details) {
    if (!d || typeof d.body !== "string" || !d.body.trim() ||
        Object.keys(d).some(k => !["at", "body", "to"].includes(k)) ||
        ("at" in d && "to" in d)) throw Error("Invalid detail")
    if ("to" in d && (!d.to || !prior.has(d.to))) throw Error("Unknown detail ID")
    const id = "detail_" + crypto.randomUUID()
    if ("at" in d) {
      if (typeof d.at !== "string") throw Error("Invalid location")
      checked.push({ ...d, id, excerpt: await checkout.excerpt(candidate.revision, d.at) })
    } else checked.push({ ...d, id })
  }
  return { kind, author: call.sessionID, sourceID: call.messageID, round, candidate, timestamp: Date.now(), details: checked }
}

function answer(messages: Message[], prompt: { id: string; text: string }, sent: Feedback, a: Assignment, model: Model) {
  const start = receipt(messages, prompt)
  if (!start) return
  const rest = messages.slice(messages.indexOf(start) + 1)
  if (rest.some(m => submission(m, a))) throw Error("Superseded review")
  const idle = rest.findIndex(m => m.type === "idle")
  if (idle < 0) return
  if (rest[idle].outcome !== "succeeded") throw Error("Reviewer execution failed or interrupted")
  const run = rest.slice(0, idle)
  if (run.some(m => m.type === "assistant" && !m.time?.completed && !m.error)) return
  const last = run.findLast(m => m.type === "assistant")
  const text = last?.content?.filter(p => p.type === "text").map(p => p.text).join("\n").trim()
  if (!text || last?.finish !== "stop" || last.error || last.retry ||
      last.agent !== "reviewer" || !sameModel(last.model, model)) throw Error("Missing successful reviewer reply")
  const completed = last.time!.completed!
  const actions = calls(run, model, "reviewer")
  // A legacy blocker still vetoes any decision in the same execution.
  const hand = actions.findLast(c => c.name === "raise_hand" && c.value.round === sent.round &&
    c.value.sourceID === c.message.id && c.value.author === a.reviewer)
  if (hand || !run.some(m => m.content?.some(p => p.type === "tool" && p.name === "feedback")))
    return { text, completed, response: { kind: "unapproved", round: sent.round } }
  const decision = actions[0]
  if (actions.length !== 1 || decision.name !== "feedback" || decision.value.author !== a.reviewer ||
      decision.value.sourceID !== decision.message.id || decision.value.round !== sent.round || !Bun.deepEquals(decision.value.candidate, sent.candidate) ||
      !["changes", "discuss", "approve"].includes(decision.value.kind) ||
      decision.value.kind !== decision.input?.kind) throw Error("Missing or unrelated reviewer feedback")
  return { text, completed, response: { ...decision.value, replyID: decision.message.id } }
}

export function review(root: string, session: Sessions, catalog: Catalog,
  io = { history, pending }, timeout = 30 * 60_000) {
  const active = new Set<string>()
  const get = (sessionID: string) => session.get({ sessionID })

  async function member(id: string) {
    const s = await get(id)
    const a = s.metadata?.team
    if (!a) return
    if (a.workspace !== root || !["worker", "reviewer"].includes(a.role) || id !== a[a.role] ||
        a.team !== teamKey(root, a.origin, a.repository, a.objectiveHash) ||
        !a.base || !a.identity ||
        a.worker !== members(a.team).worker || a.reviewer !== members(a.team).reviewer)
      throw Error("Team identity mismatch")
    const peer = a.role === "worker" ? "reviewer" : "worker"
    if (!Bun.deepEquals((await get(a[peer])).metadata?.team, { ...a, role: peer }))
      throw Error("Team identity mismatch")
    const [ref, variant] = (a.role === "worker" ? a.workerModel : a.reviewerModel).split("#")
    const [providerID, model] = ref.split("/")
    verify(s, a, { providerID, id: model, variant })
    return { a, model: s.model! }
  }

  async function objective(a: Assignment) {
    const worker = await io.history(a.worker)
    const source = worker.find(m => m.id === "msg_" + digest(a.worker + ":assignment"))
    const text = source?.text?.split("\n\nObjective:\n").slice(1).join("\n\nObjective:\n")
    if (!text || digest(text) !== a.objectiveHash || !assignmentReceipt(worker, a, text))
      throw Error("Missing worker assignment")
    return text
  }

  async function assigned(call: Call) {
    if (call.codemode || call.automation) throw Error("Expected direct team call")
    const found = await member(call.sessionID)
    if (!found) throw Error("Assigned engineers only")
    await objective(found.a)
    return found.a
  }

  async function run(input: Input, call: Call) {
    const { sessionID, signal } = call
    const a = await assigned(call)
    const worker = a.role === "worker"
    if (!(worker ? ["request", "discuss"] : ["changes", "discuss", "approve"]).includes(input.kind))
      throw Error("Invalid feedback for this role")
    const checkout = await project(root, a.repository, a.team, a.title)
    async function validate() {
      signal.throwIfAborted()
      const config = settings(root)
      if (config.worker !== a.workerModel || config.reviewer !== a.reviewerModel ||
          checkout.branch !== a.branch || checkout.worktree !== a.worktree) throw Error("Team configuration changed")
      await checkout.prepare(a)
      const selected = await models(catalog, checkout.worktree, config, signal)
      verify(await get(a.worker), { ...a, role: "worker" }, selected.worker)
      verify(await get(a.reviewer), { ...a, role: "reviewer" }, selected.reviewer)
      return selected.reviewer
    }
    const model = await validate()
    const inbox = await io.pending(a.reviewer)
    const messages = await io.history(a.reviewer)
    const turn = current(messages)
    const candidate = await checkout.candidate()
    const ids = priorDetails(messages, a, model)
    if (!worker) {
      const sent = openRound(turn, a, model)
      if (!sent) throw Error("No unanswered review request")
      if (!Bun.deepEquals(candidate, sent.candidate)) throw Error("Stale review")
      return prepare(input, call, sent.round, candidate, checkout, ids)
    }
    if (reviewPending(turn, inbox, a)) throw Error("Another review is pending")
    const sent = await prepare(input, call, crypto.randomUUID(), candidate, checkout, ids)
    const { author, ...request } = sent
    const text = prefix + JSON.stringify(request)
    const prompt = { sessionID: a.reviewer, id: reviewID(a, text), text }
    signal.throwIfAborted()
    await send(session, prompt)
    signal.throwIfAborted()
    await session.wait({ sessionID: a.reviewer })
    for (;;) {
      signal.throwIfAborted()
      const decision = answer(await io.history(a.reviewer), prompt, sent, a, model)
      if (decision) {
        if ((await get(sessionID)).revert) throw Error("Worker revert staged")
        // A successful stop without a decision closes the wait even if
        // the native explanation has not reached the worker yet.
        if (decision.response.kind === "unapproved") {
          signal.throwIfAborted()
          return decision.response
        }
        // Wait for native delivery too: a late child result can wake an
        // already-idle worker. It may contain a separate oversight answer.
        const notices = [...await io.pending(sessionID), ...await io.history(sessionID)]
        const delivered = notices.some(m => {
          const meta = m.metadata ?? m.payload?.metadata
          return m.type === "synthetic" && meta?.source === "subagent" && meta.childID === a.reviewer &&
            meta.state === "completed" && (m.time?.created ?? 0) >= decision.completed &&
            (m.text ?? m.payload?.text)?.includes(decision.text)
        })
        if (delivered) {
          await validate()
          if (!Bun.deepEquals(candidate, await checkout.candidate())) throw Error("Stale review")
          signal.throwIfAborted()
          return decision.response
        }
      }
      await Bun.sleep(750)
    }
  }

  const feedback = {
    name: "feedback", options,
    description: "Worker: request or discuss and wait. Reviewer: changes, discuss or approve the exact submitted candidate. Details required except request and approve.",
    input: shape({ kind: { enum: ["request", "discuss", "changes", "approve"], type: "string" },
      details: { type: "array", items: shape({ body: string, at: string, to: string }, ["body"]) } }, ["kind"]),
    async execute(input: Input, call: Call) {
      if (active.has(call.sessionID)) throw Error("Review already running")
      active.add(call.sessionID)
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(timeout)])
      try {
        signal.throwIfAborted()
        const stopped = new Promise<never>((_, reject) => signal.addEventListener("abort",
          () => reject(Error(`Review interrupted or timed out: ${call.sessionID}`)), { once: true }))
        return result(await Promise.race([run(input, { ...call, signal }), stopped]))
      } finally {
        active.delete(call.sessionID)
      }
    },
  }

  async function context(sessionID: string) {
    const found = await member(sessionID)
    if (!found) return
    const { a } = found
    return `Team role: ${a.role}\nPrimary: ${join(root, "repositories", a.repository, "main")}\nObjective:\n${await objective(a)}`
  }

  return { feedback, context }
}
