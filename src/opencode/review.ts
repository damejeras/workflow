import { join } from "node:path"
import { digest } from "../objectives/evaluate"
import { project } from "../project"
import { settings } from "../settings"
import { eligible, history, members, pending, teamKey, type Message, type Model, type Sessions } from "./client"
import { assignment, models, receipt, reservation, sameModel, send, shape, verify, type Call, type Catalog } from "./delegate"

type Input = { requestID: string; evidence: string }
const string = { type: "string", minLength: 1 }
const prefix = "Independent review request: "

function publicText(m?: Message) {
  return m?.content?.filter(p => p.type === "text").map(p => p.text).join("\n").trim()
}

// Queue delivery can append an oversight turn before the same idle. Bind the
// answer to the individual prompt, then wait for the whole run to succeed.
export function answer(messages: Message[], id: string, model: Model) {
  const start = messages.findIndex(m => m.id === id)
  if (start < 0) return
  const rest = messages.slice(start + 1)
  if (rest.some(m => m.type === "user" && m.text?.startsWith(prefix)))
    throw new Error("Superseded review")
  const idle = rest.findIndex(m => m.type === "idle")
  if (idle < 0) return
  if (rest[idle].outcome !== "succeeded") throw new Error("Reviewer execution failed or interrupted")
  // A 2.6.7 history read racing completion can contain the final idle
  // alongside a still-streaming assistant snapshot. Read it again within
  // the existing deadline, including any queued oversight reply.
  if (rest.slice(0, idle).some(m => m.type === "assistant" && !m.finish && !m.time?.completed && !m.error))
    return
  const end = rest.findIndex(m => m.type === "user" || m.type === "idle")
  const reply = rest.slice(0, end).findLast(m => m.type === "assistant")
  const text = publicText(reply)
  if (!reply || !text || reply.finish !== "stop" || !reply.time?.completed || reply.retry || reply.error ||
      reply.agent !== "build" || !sameModel(reply.model, model) || reply.content?.some(p => p.type === "tool"))
    throw new Error("Missing successful reviewer reply")
  const last = rest.slice(0, idle).findLast(m => m.type === "assistant" && m.finish === "stop")
  return { reply, text, last: publicText(last) }
}

export function review(root: string, session: Sessions, catalog: Catalog,
  io = { history, pending }, timeout = 30 * 60_000) {
  const active = new Set<string>()

  async function run({ requestID, evidence }: Input, { sessionID, signal }: Call) {
    const get = (sessionID: string) => session.get({ sessionID })
    const member = (await get(sessionID)).metadata?.team
    if (!member || member.role !== "worker" || member.worker !== sessionID ||
        member.team !== teamKey(root, member.origin, member.repository, member.objectiveHash))
      throw new Error("Only the assigned worker can request review")
    const a = member
    if (!Bun.deepEquals(reservation(root, member.team).read(), member) || a.workspace !== root ||
        a.worker !== members(a.team).worker || a.reviewer !== members(a.team).reviewer)
      throw new Error("Team identity mismatch")
    const checkout = await project(root, a.repository, a.team)
    async function validate() {
      signal.throwIfAborted()
      const config = settings(root)
      if (config.worker !== a.workerModel || config.reviewer !== a.reviewerModel ||
          checkout.branch !== a.branch || checkout.worktree !== a.worktree ||
          !eligible(await get(a.origin), a.origin, root)) throw new Error("Team configuration changed")
      await checkout.prepare(a)
      const selected = await models(catalog, checkout.worktree, config, signal)
      verify(await get(sessionID), a, selected.worker)
      verify(await get(a.reviewer), { ...a, role: "reviewer" }, selected.reviewer)
      return selected.reviewer
    }
    const model = await validate()
    const worker = await io.history(sessionID)
    const source = worker.find(m => m.id === "msg_" + digest(sessionID + ":assignment"))
    const objective = source?.text?.split("\n\nObjective:\n").slice(1).join("\n\nObjective:\n")
    if (!objective || digest(objective) !== a.objectiveHash || !receipt(worker, await assignment(a, objective)))
      throw new Error("Missing worker assignment")
    const candidate = await checkout.candidate()
    const guidance = await Bun.file(join(import.meta.dir, "../agents/reviewer.md")).text()
    const id = "msg_" + digest(JSON.stringify([a.reviewer, requestID]))
    const header = `${requestID} ${candidate.revision}`
    const text = `${prefix}${requestID}\n${guidance}\nStart with exactly one line: APPROVED ${header} or CHANGES ${header}.\nPrimary: ${checkout.main}\nCandidate: ${JSON.stringify(candidate)}\nEvidence: ${evidence}\nObjective:\n${objective}`
    const prompt = { sessionID: a.reviewer, id, text }
    const inbox = await io.pending(a.reviewer)
    const messages = await io.history(a.reviewer)
    const existing = receipt(messages, prompt)
    if (!existing && !receipt(inbox, prompt)) {
      if (inbox.some(m => m.payload?.text?.startsWith(prefix)) ||
          messages.slice(messages.findLastIndex(m => m.type === "idle") + 1).some(m => m.text?.startsWith(prefix)))
        throw new Error("Another review is pending")
      signal.throwIfAborted()
      await send(session, prompt)
    }
    signal.throwIfAborted()
    await session.wait({ sessionID: a.reviewer })
    // Wait covers execution. Inbox delivery and complete transcript
    // snapshots can lag it, so reconcile both under the same deadline.
    for (;;) {
      signal.throwIfAborted()
      const records = await io.history(a.reviewer)
      const result = receipt(records, prompt) && answer(records, id, model)
      if (result) {
        const { reply, text, last } = result
        // Native child delivery is a steer. Returning before it is enqueued
        // can wake an already-idle worker and produce a second root report.
        const line = text.split("\n")[0]
        if (line !== `APPROVED ${header}` && line !== `CHANGES ${header}`)
          throw new Error("Unrelated or malformed review decision")
        const notices = [...await io.pending(sessionID), ...await io.history(sessionID)]
        const native = notices.filter(m => {
          const meta = m.metadata ?? m.payload?.metadata
          return m.type === "synthetic" && meta?.source === "subagent" && meta.childID === a.reviewer &&
            meta.state === "completed" && (m.time?.created ?? 0) >= reply.time!.completed!
        })
        const includes = (body: string) => native.some(m => (m.text ?? m.payload?.text)?.includes(body))
        if (last && includes(last)) {
          await validate()
          if (!Bun.deepEquals(candidate, await checkout.candidate())) throw new Error("Stale review")
          signal.throwIfAborted()
          // A queued oversight answer can displace the decision at idle.
          const fallback = includes(text) ? {} : { text, note: "Native result is a separate oversight answer." }
          return { requestID, reviewer: a.reviewer, replyID: reply.id, revision: candidate.revision, ...fallback }
        }
        if ((await get(sessionID)).revert) throw new Error(`Worker revert staged; inspect retained review ${requestID}`)
      }
      await Bun.sleep(750)
    }
  }

  return {
    name: "team_review",
    options: { codemode: false },
    description: "Assigned worker only. Await review of clean HEAD. Reuse requestID and evidence only to recover an identical request.",
    input: shape({ requestID: string, evidence: string }),
    output: shape({ requestID: string, reviewer: string, replyID: string, revision: string, text: string, note: string },
      ["requestID", "reviewer", "replyID", "revision"]),
    async execute(input: Input, call: Call) {
      if (call.codemode || call.automation || typeof input.requestID !== "string" || !/^[\w.-]{1,100}$/.test(input.requestID) || !input.evidence.trim())
        throw new Error("Expected direct worker request ID and evidence")
      if (active.has(call.sessionID)) throw new Error("Review already running")
      active.add(call.sessionID)
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(timeout)])
      try {
        signal.throwIfAborted()
        const stopped = new Promise<never>((_, reject) => signal.addEventListener("abort",
          () => reject(new Error(`Review interrupted or timed out: ${call.sessionID} ${input.requestID}`)), { once: true }))
        return { output: await Promise.race([run(input, { ...call, signal }), stopped]) }
      } finally {
        active.delete(call.sessionID)
      }
    },
  }
}