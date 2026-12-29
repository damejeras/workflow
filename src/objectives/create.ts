import { dispatch, token } from "./objective"
import type { Store } from "../storage/store"
import { find, requireText, type Command, type Config } from "../request"

export function create(store: Store, c: Command, config: Config, repository: string) {
  const { args, session } = c
  const contract = requireText(args.contract, "Markdown contract")
  let heading: string | undefined
  Bun.markdown.render(contract, {
    heading(text) {
      heading ??= text.trim().replace(/[\r\n]+/g, " ")
      return ""
    },
  })
  const title = requireText(heading, "first Markdown heading")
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
    repository,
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
  return { id: o.id, name: o.name, repository: o.repository, worker: o.worker, reviewer: o.reviewer, state: "queued" }
}

export function revise(store: Store, c: Command) {
  const o = find(store, c.target)
  const { args } = c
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
    o.contract = requireText(args.contract, "--file")
    dispatch(
      o,
      "The owner revised the objective. Set aside superseded directions and reassess the current contract.",
    )
  }
  store.save(o)
  return { id: o.id, revision: o.revision }
}
