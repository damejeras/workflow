import { reserve, team, expire } from "../storage/team"
import { dispatch, token } from "./objective"
import type { Store } from "../storage/store"
import { find, requireText, type Command, type Config } from "../request"

export function create(store: Store, c: Command, config: Config, repository: string) {
  const { args } = c
  const contract = requireText(args.contract, "Markdown contract")
  const title = headingOf(contract)
  return allocate(store, c, config, repository, title, contract)
}

export function headingOf(contract: string) {
  let heading: string | undefined
  Bun.markdown.render(contract, {
    heading(text) {
      heading ??= text.trim().replace(/[\r\n]+/g, " ")
      return ""
    },
  })
  return requireText(heading, "first Markdown heading")
}

function allocate(store: Store, c: Command, config: Config, repository: string, title: string, contract: string) {
  const { args, session } = c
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
  if (c.action !== "team") store.subscribe(session, o.id)
  return { id: o.id, name: o.name, repository: o.repository, worker: o.worker, reviewer: o.reviewer, state: "queued" }
}

export function revise(store: Store, c: Command) {
  const o = find(store, c.target)
  const { args } = c
  if (o.revision !== Number(args.revision) || (o.intervention?.ref ?? "") !== (args.ref ?? ""))
    throw new Error("Changed contract or intervention. Inspect current state before proceeding.")
  if (o.phase === "landing" || o.phase === "withdrawing")
    throw new Error("Reconcile pending external effects first")
  if (o.team) {
    if (!team(store, o.id).started) {
      if (c.action === "revise") throw new Error("Withdraw this unstarted reservation and delegate the revised text")
      expire(store, o, "Withdrawn before dispatch")
      return { id: o.id, revision: o.revision + 1 }
    }
    if (c.action === "revise") {
      const contract = requireText(args.contract, "--file")
      o.title = headingOf(contract)
      reserve(store, o.id, o.repository, contract)
    }
    store.db.run("UPDATE teams SET waiter=NULL, superseded=1 WHERE id=?", [o.id])
  }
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
