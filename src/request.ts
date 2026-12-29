import { waiting } from "./storage/team"
import type { Store } from "./storage/store"
import { progress, state, type Objective } from "./objectives/objective"

export interface Command {
  action: string
  session: string
  target: string
  args: Record<string, string>
}

export function requireText(text: string | undefined, field: string) {
  if (typeof text !== "string" || !text.trim()) throw new Error(`Missing ${field}`)
  return text
}

export function describe(o: Objective, store: Store) {
  return {
    id: o.id,
    waiter: waiting(store, o),
    name: o.name,
    repository: o.repository,
    title: o.title,
    contract: o.contract,
    revision: o.revision,
    worker: o.worker,
    reviewer: o.reviewer,
    base: o.base,
    dependsOn: o.dependsOn,
    intervention: o.intervention,
    lastDecision: o.lastDecision,
    assessment: o.assessment,
    state: state(o),
    progress: progress(o),
  }
}

export function find(store: Store, target: string) {
  const o = store.get(Number(target))
  if (!o) throw new Error("Objective is closed or unknown")
  return o
}

export type Config = {
  worker: string
  reviewer: string
  evaluator: string
  jevThreshold: number
  pollSeconds: number
  idleSeconds: number
}
