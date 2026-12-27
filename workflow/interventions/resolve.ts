import type { Store } from "../storage/store"
import { find, requireText, type Command } from "../request"
import { dispatch, token } from "../objectives/objective"
import { checked } from "../objectives/create"

export function intervene(store: Store, c: Command) {
  const { action, session, args } = c
  const o = find(store, c.target)
  const b = o.intervention
  if (!b || b.ref !== args.ref) {
    const facts = b ?? o.lastDecision ?? "No open question"
    throw new Error(`Stale intervention. Read the current facts: ${JSON.stringify(facts)}`)
  }

  if (action === "acquire" || action === "takeover") {
    if (action === "acquire" && b.handler) throw new Error(`Already handled by ${b.handler}`)
    if (action === "takeover") requireText(args.authorized, "--authorized (owner direction)")
    b.handler = session
    b.heldSince = new Date(store.now()).toISOString()
  } else {
    if (
      b.handler !== session &&
      !(action === "resolve" && args.takeover === "true" && args.authorized?.trim())
    )
      throw new Error("Acquire the question or provide explicit takeover authority")
    if (action === "release") {
      delete b.handler
      delete b.heldSince
    } else {
      const decision = requireText(args.decision, "--decision")
      const basis = requireText(args.basis, "--basis")
      if (args.contract !== undefined) {
        requireText(args.authorized, "--authorized for amended contract")
        o.contract = checked(store, c)
        o.revision++
      } else if (args.retry !== "true") {
        throw new Error(
          "Supply evaluated --file including the decision, or --retry for purely operational recovery",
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
  }
  b.ref = token("int_")
  store.save(o)
  return { id: o.id, ref: b.ref, handler: b.handler }
}
