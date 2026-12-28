import type { Store } from "../storage/store"
import { progress, state } from "../objectives/objective"

export function overview(store: Store) {
  return {
    objectives: store.list().map((o) => ({
      id: o.id,
      name: o.name,
      repository: o.repository,
      title: o.title,
      revision: o.revision,
      state: state(o),
      progress: progress(o),
      attention: o.intervention,
    })),
    hold: store.hold(),
    accounts: store.accounts(),
    cleanup: store.db.query("SELECT name,repository,error FROM cleanup WHERE error IS NOT NULL").all(),
  }
}

// Inject identifiers and state only. Questions, advice and peer prose are
// untrusted data and can be retrieved through `show` and `list`.
export function context(store: Store, session: string) {
  if (!store.registered(session)) return ""
  const subscribed = new Set(
    store.db
      .query<{ objective: number }, [string]>("SELECT objective FROM subscriptions WHERE session=?")
      .all(session)
      .map((s) => s.objective),
  )
  const lines: string[] = []
  const events = store.db.query<{ id: number; objective: number; kind: string }, [string]>(
    `SELECT id,objective,kind FROM events
     WHERE session=? AND injected=0 AND message IS NOT NULL ORDER BY id`,
  ).all(session)
  for (const event of events)
    lines.push(`<event id="${event.id}" objective="${event.objective}" type="${event.kind}"/>`)
  if (store.hold()) lines.push("Local integration paused by release hold.")
  const pending = store.accounts().map((a) => a.objective)
  if (pending.length)
    lines.push(`Owner accounts pending: ${pending.slice(0, 10).join(", ")}. See ./bin/wf list.`)
  const rows = store.list()
  const blocked = rows.filter((o) => o.intervention)
  for (const o of blocked.slice(0, 12)) {
    const b = o.intervention!
    lines.push(
      `Blocked ${o.id}, ${!b.handler ? "unassigned" : b.handler === session ? "your intervention" : "held elsewhere"}; ./bin/wf show ${o.id}`,
    )
  }
  if (blocked.length > 12) lines.push(`${blocked.length} blocked in total; see ./bin/wf list.`)
  for (const o of rows.filter((o) => subscribed.has(o.id) && !o.intervention).slice(0, 12)) {
    lines.push(`Objective ${o.id}: ${state(o)} (${o.failure ? "retrying" : o.phase}).`)
  }
  if (store.db.query("SELECT 1 FROM cleanup WHERE error IS NOT NULL LIMIT 1").get())
    lines.push("Worktree cleanup needs attention; see ./bin/wf list.")
  return lines.length ? `<workflow>\n${lines.join("\n")}\n</workflow>` : ""
}
