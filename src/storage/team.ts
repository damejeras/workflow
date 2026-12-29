import type { Store } from "./store"
import { alive } from "../opencode/waiter"
import { digest } from "../objectives/evaluate"
import type { Objective } from "../objectives/objective"

export type Team = {
  id: number
  listener: string
  caller: string
  invocation: string
  waiter: string | null
  fingerprint: string
  notice: string
  observed: number
  started: number
  superseded: number
  deadline: number | null
  outcome: string | null
}

export function team(store: Store, id: number) {
  return store.db.query<Team, [number]>("SELECT * FROM teams WHERE id=?").get(id)!
}

export function attached(store: Store, o: Objective) {
  return !o.team || alive(team(store, o.id).waiter)
}

export function waiting(store: Store, o: Objective) {
  if (!o.team) return
  const t = team(store, o.id)
  return alive(t.waiter) ? `live (${t.listener})` : "missing; inspect before wf recover"
}

export function available(store: Store, repository: string, contract: string, id?: number) {
  const key = digest(JSON.stringify([repository, contract]))
  const prior = store.db.query<Team, [string]>(
    "SELECT teams.* FROM reservations JOIN teams USING(id) WHERE digest=?",
  ).get(key)
  if (prior) {
    if (prior.id === id) return undefined
    const state = prior.outcome ?? `${store.get(prior.id)?.phase}, waiter ${alive(prior.waiter) ? "live" : "missing"}`
    throw new Error(`Duplicate objective #${prior.id}: ${state}`)
  }
  return key
}

export function reserve(store: Store, id: number, repository: string, contract: string) {
  const key = available(store, repository, contract, id)
  if (key) store.db.run("INSERT INTO reservations VALUES (?,?)", [key, id])
}

export function expire(store: Store, o: Objective, reason: string) {
  store.db.transaction(() => {
    const t = team(store, o.id)
    if (t.started || t.outcome) return
    // Close as withdrawn so CLI dependencies cannot start on an expired prerequisite.
    o.phase = "withdrawing"
    store.close(o, reason, o.checkoutBase)
    store.db.run("UPDATE teams SET outcome=?, retire=? WHERE id=?", [
      JSON.stringify({ error: reason }), JSON.stringify(o.prepared ?? []), o.id,
    ])
    store.db.run("DELETE FROM reservations WHERE id=?", [o.id])
  })()
}
