export type Phase = "provision" | "dispatch" | "working" | "assess" | "landing" | "withdrawing"

export interface Intervention {
  ref: string
  question: string
  recommendation?: string
  resumePair?: boolean
}

export interface Assessment {
  commit?: string
  base: string
  evidence: string
  account: string
}

export interface Objective {
  id: number
  name: string
  readonly repository: string
  title: string
  contract: string
  revision: number
  origin: string
  prepared?: string[]
  verdict?: { round: string; base: string; commit?: string; evidence: string }
  alert?: "permission" | "idle"
  activity?: number
  worker: string
  reviewer: string
  workerModel: string
  reviewerModel: string
  phase: Phase
  base?: string
  checkoutBase?: string
  commissioned?: boolean
  pauseBeforeDispatch?: boolean
  intervention?: Intervention
  assessment?: Assessment
  lastDecision?: string
  // Each assignment round fences old reports, even with the same pair and contract.
  round: string
  instruction: string
  dispatch?: { worker: string; reviewer: string; workerText: string; reviewerText: string }
  updated: number
  attempts: number
  retryAt?: number
  outageSince?: number
  failure?: string
  nudge?: string
  readySince?: number
  reconciliations: number
  priorityUntil?: number
}

// The Git object ID binds the exact tree, parent and commit message.
export function requireVerdict(o: Objective, base: string, commit?: string) {
  const v = o.verdict
  if (!v || o.worker === o.reviewer || base !== o.base || v.round !== o.round ||
      v.base !== base || v.commit !== commit)
    throw new Error("Missing matching independent reviewer verdict for this round")
}

export function token(prefix = "") {
  return prefix + crypto.randomUUID().replaceAll("-", "")
}

export function state(o: Objective): "queued" | "active" | "blocked" {
  if (o.intervention) return "blocked"
  return o.phase === "provision" && !o.commissioned ? "queued" : "active"
}

export function progress(o: Objective) {
  if (o.intervention) return "Waiting for a decision"
  if (o.failure) return `Retrying: ${o.failure}`
  if (o.phase === "provision" && o.commissioned) return "Resuming the existing pair"
  switch (o.phase) {
    case "provision":
      return "Awaiting assignment"
    case "dispatch":
      return "Delivering instructions"
    case "working":
      return o.reconciliations
        ? "Reconciling with the primary checkout"
        : "Assigned to worker and reviewer"
    case "assess":
      return "Assessment received; awaiting verification"
    case "landing":
      return "Confirming local integration"
    case "withdrawing":
      return "Stopping the assignment"
  }
}

export function attention(o: Objective, question: string, recommendation?: string, resumePair = false) {
  o.intervention = { ref: token("int_"), question, recommendation, resumePair }
}

export function dispatch(o: Objective, instruction: string) {
  o.round = token("work_")
  o.instruction = instruction
  o.assessment = o.verdict = o.alert = o.activity = undefined
  o.nudge = undefined
  o.dispatch = undefined
  o.phase = "provision"
}

export function snapshot(o: Objective) {
  const b = o.intervention
  return {
    id: o.id,
    name: o.name,
    repository: o.repository,
    title: o.title,
    contract: o.contract,
    state: state(o),
    progress: progress(o),
    question: b?.question,
    recommendation: b?.recommendation,
    ref: b?.ref,
  }
}
