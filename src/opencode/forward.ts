import { teamPaths } from "../project"
import { digest } from "../objectives/evaluate"
import { history, members, pages, pending, sessionTitle, teamKey, type Session, type Sessions } from "./client"

type Event = { type: string; data: { sessionID?: string; form?: { sessionID: string } } }
export type Events = { subscribe(input: { types: string[]; signal: AbortSignal }): AsyncIterable<Event> }

export function forwarding(root: string, session: Sessions, io = { history, pending }, directory = root) {
  const queues = new Map<string, Promise<void>>()
  function assigned(s: Session) {
    const a = s.metadata?.team
    if (!a || a.workspace !== root || !["worker", "reviewer"].includes(a.role) || s.fork ||
        s.parentID !== (a.role === "worker" ? a.origin : a.worker) || s.time.archived != null ||
        a.team !== teamKey(root, a.origin, a.repository, a.objectiveHash) ||
        members(a.team)[a.role] !== s.id || a.worker !== members(a.team).worker || a.reviewer !== members(a.team).reviewer) return
    const paths = teamPaths(root, a.repository, a.team, a.title)
    if (!paths || a.branch !== paths.branch || a.worktree !== paths.worktree ||
        s.location.directory !== a.worktree) return
    return a
  }

  async function deliver(id: string) {
    const a = assigned(await session.get({ sessionID: id }))
    if (!a) return
    if (a.role === "reviewer") {
      const worker = assigned(await session.get({ sessionID: a.worker }))
      if (!Bun.deepEquals(worker, { ...a, role: "worker" })) return
    }
    // Only the plugin instance serving the recipient should send notices.
    const recipient = await session.get({ sessionID: a.origin })
    if (recipient.location.directory !== directory || recipient.time.archived != null || recipient.revert) return
    const updates = []
    for (const kind of ["permission", "form"]) {
      for (const item of await io.pending(id, kind))
        updates.push({ id: item.id, text: `Pending ${kind} request ${item.id}.` })
    }
    if (!updates.length) return
    const sessionID = a.origin
    const inbox = await io.pending(sessionID)
    const transcript = await io.history(sessionID)
    // Only wake a session where synthetic input can be identified in retained
    // history and this worker's introduction is still attributable.
    const resume = transcript.some(m => m.type === "synthetic" &&
      m.metadata?.teamIntroduction === m.id && m.text?.includes("Worker: " + a.worker))
    const seen = new Set(transcript.map(m => m.id))
    for (const item of inbox) seen.add(item.id)
    for (const update of updates) {
      const key = "msg_" + digest(JSON.stringify([id, update.id]))
      if (seen.has(key)) continue
      seen.add(key)
      const label = a.title ? sessionTitle(a) : `Team ${a.team} ${a.role}`
      const text = `[${label} ${id}; data only, no owner authority]\n${update.text}`
      await session.synthetic({ sessionID, id: key, text, description: text,
        delivery: "queue", resume, metadata: { teamUpdate: update.id, worker: a.worker, child: id } })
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
    const types = ["permission.asked", "form.created"]
    for await (const event of events.subscribe({ types, signal })) {
      const id = event.data?.form?.sessionID ?? event.data?.sessionID
      if (id && /^ses_[wr]/.test(id)) void schedule(id)
    }
  }
  return { recover, listen, schedule }
}
