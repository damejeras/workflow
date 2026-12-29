import type { Store } from "../storage/store"
import { requireText, type Command } from "../request"
import { dispatch } from "../objectives/objective"

export function intervene(store: Store, c: Command) {
  const o = store.list().find(row => row.intervention?.ref === c.target)
  if (!o?.intervention) throw new Error("Stale or unknown question")
  const b = o.intervention
  o.lastDecision = requireText(c.args.answer, "decision and reasoning")
  o.intervention = undefined
  o.attempts = o.reconciliations = o.nudges = 0
  o.retryAt = o.failure = o.priorityUntil = o.outageSince = undefined
  o.updated = store.now()
  if (b.resumePair) {
    o.pauseBeforeDispatch = o.commissioned
    dispatch(o, `Question: ${b.question}\nDecision: ${o.lastDecision}. Verify the obstacle is resolved and reassess.`)
  }
  store.save(o)
  return { id: o.id, revision: o.revision, resolved: true }
}
