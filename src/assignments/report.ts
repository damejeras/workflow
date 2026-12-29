import { find, requireText, type Command } from "../request"
import type { Store } from "../storage/store"
import { attention } from "../objectives/objective"

export function report(store: Store, c: Command) {
  const { args } = c
  const o = find(store, c.target)
  const reviewing = c.action === "verdict"
  if (reviewing && (!o.team || o.worker === o.reviewer || args.question))
    throw new Error("Expected independent team verdict")
  if ((reviewing ? o.reviewer : o.worker) !== c.session || o.round !== args.round || o.phase !== "working" || o.intervention)
    throw new Error("Obsolete or unassigned report. Check the current instructions.")
  if (args.question) {
    attention(o, requireText(args.question, "--question"), args.recommendation, true)
  } else {
    if (args.approved !== "true") throw new Error("Independent approval is required")
    if (!!args.commit === !!args.satisfied) throw new Error("Report either --commit or --satisfied")
    const base = requireText(args.base, "--base")
    if (base !== o.base || (args.satisfied && args.satisfied !== base))
      throw new Error("Incorrect assessed base")
    if (args.commit && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(args.commit))
      throw new Error("Expected a full commit ID")
    if (reviewing) {
      o.verdict = { base, round: o.round, commit: args.commit, evidence: requireText(args.evidence, "--evidence") }
      store.save(o)
      return { id: o.id, accepted: true }
    }
    if (o.team && (o.verdict?.round !== o.round || o.verdict.base !== base || o.verdict.commit !== args.commit))
      throw new Error("Missing matching independent reviewer verdict for this round")
    o.assessment = {
      commit: args.commit,
      base,
      evidence: requireText(args.evidence, "--evidence"),
      account: requireText(args.account, "--account"),
    }
    o.phase = "assess"
    o.readySince ??= store.now()
  }
  o.updated = store.now()
  o.retryAt = o.failure = o.outageSince = undefined
  store.save(o)
  return { id: o.id, repository: o.repository, accepted: true }
}
