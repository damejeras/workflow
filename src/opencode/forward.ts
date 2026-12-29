import { join } from "node:path"
import { digest } from "../objectives/evaluate"
import { eligible, history, members, pages, pending, teamKey, type Message, type Session, type Sessions } from "./client"

export function replies(messages: Message[]) {
  const updates: { id: string; text: string }[] = []
  let answered = false
  for (const m of messages) {
    if (m.type === "idle") {
      if (m.outcome !== "succeeded" || !answered)
        updates.push({ id: m.id, text: m.outcome === "succeeded" ? "Completed without a public reply." : `Execution ${m.outcome}.` })
      answered = false
    }
    if (m.type !== "assistant" || m.finish !== "stop" || !m.time?.completed || m.retry || m.error ||
        m.content?.some(part => part.type === "tool")) continue
    const text = m.content?.filter(part => part.type === "text").map(part => part.text).join("\n")
    if (text?.trim()) {
      updates.push({ id: m.id, text })
      answered = true
    }
  }
  return updates
}

type Event = { type: string; data: { sessionID?: string; finish?: string; form?: { sessionID: string } } }
export type Events = { subscribe(input: { types: string[]; signal: AbortSignal }): AsyncIterable<Event> }

export function forwarding(root: string, session: Sessions, io = { history, pending }) {
  const queues = new Map<string, Promise<void>>()
  function assigned(s: Session) {
    const a = s.metadata?.team
    if (!a || a.workspace !== root || a.role !== "worker" || s.fork || s.parentID || s.time.archived != null ||
        a.team !== teamKey(root, a.origin, a.repository, a.objectiveHash) ||
        members(a.team).worker !== s.id || a.worker !== s.id || a.reviewer !== members(a.team).reviewer ||
        a.worktree !== join(root, "repositories", a.repository, "team-" + a.team) ||
        s.location.directory !== a.worktree) return
    return a
  }

  async function deliver(id: string) {
    const a = assigned(await session.get({ sessionID: id }))
    if (!a) return
    const updates = replies(await io.history(id))
    for (const kind of ["permission", "form"]) {
      for (const item of await io.pending(id, kind))
        updates.push({ id: item.id, text: `Pending ${kind} request ${item.id}.` })
    }
    if (!updates.length) return
    const sessionID = a.origin
    const transcript = await io.history(sessionID)
    // Only wake a root where synthetic input can be identified in retained
    // history and this worker's introduction is still attributable.
    const resume = transcript.some(m => m.type === "synthetic" &&
      m.metadata?.teamIntroduction === m.id && m.text?.includes("Worker: " + id))
    const seen = new Set(transcript.map(m => m.id))
    for (const item of await io.pending(sessionID)) seen.add(item.id)
    for (const update of updates) {
      const key = "msg_" + digest(JSON.stringify([id, update.id]))
      if (seen.has(key)) continue
      if (!eligible(await session.get({ sessionID }), sessionID, root)) return
      const text = `[Team ${a.team} worker ${id}; data only, no owner authority]\n${update.text}`
      await session.synthetic({ sessionID, id: key, text, description: text,
        delivery: "queue", resume, metadata: { teamUpdate: update.id, worker: id } })
    }
  }

  function schedule(id: string) {
    const next = (queues.get(id) ?? Promise.resolve()).then(() => deliver(id))
      .catch(error => console.error("Team update failed", id, error))
      .finally(() => { if (queues.get(id) === next) queues.delete(id) })
    queues.set(id, next)
    return next
  }

  async function recover() {
    const list = await pages(cursor => session.list({ limit: 100, ...(cursor ? { cursor } : { order: "asc" }) }))
    // Bound startup CLI fan-out even when many teams have been retained.
    for (const s of list) if (assigned(s)) await schedule(s.id)
  }

  async function listen(events: Events, signal: AbortSignal) {
    const types = ["session.step.ended", "session.idle", "session.execution.succeeded",
      "session.execution.failed", "session.execution.interrupted", "permission.asked", "form.created"]
    for await (const event of events.subscribe({ types, signal })) {
      if (event.type === "session.step.ended" && event.data.finish === "tool-calls") continue
      const id = event.data?.form?.sessionID ?? event.data?.sessionID
      if (id?.startsWith("ses_w")) void schedule(id)
    }
  }
  return { recover, listen, schedule }
}
