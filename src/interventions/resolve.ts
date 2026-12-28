import type { Store } from "../storage/store"
import { find, requireText, type Command } from "../request"
import { dispatch } from "../objectives/objective"

export function intervene(store: Store, c: Command) {
  const { args } = c
  const o = find(store, c.target)
  const b = o.intervention
  if (!b || b.ref !== args.ref) {
    const facts = b ?? o.lastDecision ?? "No open question"
    throw new Error(`Stale intervention. Read the current facts: ${JSON.stringify(facts)}`)
  }

  const decision = requireText(args.decision, "--decision")
  const basis = requireText(args.basis, "--basis")
  if (args.contract !== undefined) {
    requireText(args.authorized, "--authorized for amended contract")
    o.contract = requireText(args.contract, "--file")
    o.revision++
  } else if (args.retry !== "true") {
    throw new Error(
      "Supply --file including the decision, or --retry for purely operational recovery",
    )
  }
  o.lastDecision = `${decision} (${basis})`
  o.intervention = undefined
  o.attempts = o.reconciliations = o.nudges = 0
  o.retryAt = o.failure = o.priorityUntil = o.outageSince = undefined
  o.updated = store.now()
  if (o.phase === "landing" || o.phase === "withdrawing") {
    if (args.contract !== undefined) throw new Error("Cannot amend pending external effects")
  } else if (args.contract !== undefined || b.resumePair) {
    o.pauseBeforeDispatch = o.commissioned
    dispatch(o, `Decision: ${o.lastDecision}. Verify the obstacle is resolved and reassess.`)
  }
  store.save(o)
  return { id: o.id, revision: o.revision, resolved: true }
}
