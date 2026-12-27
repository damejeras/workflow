import { dispatch, token } from "./objective"
import { digest } from "./evaluate"
import type { Store } from "../storage/store"
import { find, requireText, type Command, type Config } from "../request"

export function checked(store: Store, c: Command) {
  const text = requireText(c.args.contract, "--file")
  const key = digest(text)
  if (!store.db.query("SELECT 1 FROM evaluations WHERE digest=? AND session=?").get(key, c.session))
    throw new Error("Run evaluate on these exact contents and consider its feedback first")
  return text
}

export function create(store: Store, c: Command, config: Config) {
  const { args, session } = c
  requireText(args.authorized, "--authorized (owner instruction)")
  const contract = checked(store, c)
  const title = requireText(args.title, "--title")
  if (/[\r\n]/.test(title)) throw new Error("Title must fit on one line")
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 55)
      .replace(/^-|-$/g, "") || "objective"
  // Only existing objectives can be prerequisites. Their IDs are always older.
  const dependsOn = args.after ? args.after.split(",").map((id) => find(store, id).id) : []
  const o = store.create({
    title,
    name: "",
    contract,
    origin: session,
    dependsOn,
    revision: 1,
    phase: "provision",
    worker: token("ses_"),
    reviewer: token("ses_"),
    workerModel: config.worker,
    reviewerModel: config.reviewer,
    round: token("work_"),
    instruction: "Assess the primary revision first. Fulfil the objective only where it is unmet.",
    updated: store.now(),
    attempts: 0,
    nudges: 0,
    reconciliations: 0,
  })
  o.name = `${String(o.id).padStart(3, "0")}-${slug}`
  store.save(o)
  store.subscribe(session, o.id)
  return { id: o.id, name: o.name, worker: o.worker, reviewer: o.reviewer, state: "queued" }
}

export function revise(store: Store, c: Command) {
  const o = find(store, c.target)
  const { args } = c
  requireText(args.authorized, "--authorized (owner instruction)")
  if (o.revision !== Number(args.revision) || (o.intervention?.ref ?? "") !== (args.ref ?? ""))
    throw new Error("Changed contract or intervention. Inspect current state before proceeding.")
  if (o.phase === "landing" || o.phase === "withdrawing")
    throw new Error("Reconcile pending external effects first")
  o.revision++
  o.intervention = undefined
  o.retryAt = o.failure = o.outageSince = undefined
  o.attempts = o.reconciliations = 0
  o.readySince = o.priorityUntil = undefined
  o.updated = store.now()
  if (c.action === "withdraw") {
    o.phase = "withdrawing"
    o.round = token("cancel_")
  } else {
    o.pauseBeforeDispatch = o.commissioned
    o.contract = checked(store, c)
    dispatch(
      o,
      "The owner revised the objective. Set aside superseded directions and reassess the current contract.",
    )
  }
  store.save(o)
  return { id: o.id, revision: o.revision }
}
