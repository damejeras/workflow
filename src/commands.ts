import type { Store } from "./storage/store"
import { find, requireText, type Command, type Config } from "./request"
import { digest } from "./objectives/evaluate"
import { intervene } from "./interventions/resolve"
import { create, revise } from "./objectives/create"
import { report } from "./assignments/report"

// All remote requests run outside this transaction. Store only minimal receipts,
// never a completed contract or the contents of a peer's conversation.
export function mutation(store: Store, c: Command, config: Config) {
  const { db } = store
  const { session, action, args } = c
  const request = requireText(args.request, "--request (stable across retries)")
  const fingerprint = digest(JSON.stringify([action, c.target, Object.entries(args).sort()]))
  function replay() {
    const prior = db
      .query<{ fingerprint: string; result: string }, [string, string]>(
        "SELECT fingerprint,result FROM receipts WHERE caller=? AND request=?",
      )
      .get(session, request)
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error("Request ID reused with different input")
      return { ...JSON.parse(prior.result), replay: true }
    }
  }

  const commit = db.transaction(() => {
    const prior = replay()
    if (prior) return prior
    const result = change(store, c, config)
    db.run("INSERT INTO receipts VALUES (?,?,?,?)", [
      session,
      request,
      fingerprint,
      JSON.stringify(result),
    ])
    return result
  })
  return { replay, commit }
}

function change(store: Store, c: Command, config: Config) {
  const { session, action, target, args } = c
  const { db } = store
  if (action === "report") return report(store, c)
  if (action === "attach") {
    db.run("INSERT OR IGNORE INTO orchestrators(session) VALUES (?)", [session])
    return { session }
  }
  if (!store.registered(session)) throw new Error("Attach this owner-facing session first")
  switch (action) {
    case "create":
      return create(store, c, config)
    case "revise":
    case "withdraw":
      return revise(store, c)
    case "acquire":
    case "resolve":
    case "release":
    case "takeover":
      return intervene(store, c)
    case "subscribe": {
      const o = find(store, target)
      store.subscribe(session, o.id)
      return { id: o.id }
    }
    case "ack": {
      requireText(args.shown, "--shown (prior visible reply or owner acknowledgment)")
      if (!db.run("DELETE FROM accounts WHERE objective=?", [Number(target)]).changes)
        throw new Error("No pending account for that objective")
      return { acknowledged: Number(target) }
    }
    case "hold": {
      if (store.hold()) throw new Error("A release hold already exists")
      const reference = crypto.randomUUID()
      db.run("INSERT INTO release_hold VALUES (1,?,?)", [
        reference,
        requireText(args.reason, "--reason"),
      ])
      return { reference }
    }
    case "clear-hold": {
      requireText(args.evidence, "--evidence of verified remediation")
      if (!db.run("DELETE FROM release_hold WHERE reference=?", [target]).changes)
        throw new Error("Release hold has changed")
      return { cleared: target, evidence: args.evidence }
    }
    case "retry-cleanup": {
      const row = db.query<{ repository: string }, [string]>(
        "UPDATE cleanup SET error=NULL WHERE name=? RETURNING repository",
      ).get(target)
      if (!row) throw new Error("Unknown cleanup")
      return { name: target, repository: row.repository }
    }
    default:
      throw new Error(`Unknown operation: ${action}`)
  }
}
