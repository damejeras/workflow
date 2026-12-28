import type { overview } from "./daemon/context"
import type { Updates } from "./daemon/updates"
import type { describe } from "./request"

type Overview = ReturnType<typeof overview>
type Detail = ReturnType<typeof describe>
type Summary = Overview["objectives"][number]
type Notices = { hold?: Overview["hold"]; viewError?: string }
type Status = Notices & {
  workspace: string
  state: string
  pid?: number
  log: string
  message?: string
  update?: ReturnType<Updates["status"]>
}

// Only the formatter can start a new record, even in pasted terminal output.
function lines(rows: string[]) {
  return rows.map(row => row
    .replace(/\r\n?|[\n\u0085\u2028\u2029]/g, "\n  | ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)
  ).join("\n")
}

function notices({ hold, viewError }: Notices) {
  const rows = []
  if (hold) rows.push(`Release hold ${hold.reference}: ${hold.reason}`)
  if (viewError) rows.push(`Objective tree error: ${viewError}`)
  return rows
}

function status(s: Status) {
  const pid = s.pid ? ` (PID ${s.pid})` : ""
  const rows = [s.message ?? `Workflow ${s.state}${pid}`, `Workspace: ${s.workspace}`, `Log: ${s.log}`]
  const u = s.update
  if (u) {
    rows.push(`Running: ${u.running}`)
    if (u.available && u.available !== u.running) rows.push(`Available: ${u.available}`)
    if (u.pending) rows.push(`Update pending: ${u.pending}`)
    if (u.failed) rows.push(`Update failed: ${u.failed}`)
  }
  return lines([...rows, ...notices(s)])
}

function objective(o: Summary | Detail) {
  const rows = [`#${o.id} rev ${o.revision} ${o.state} (${o.repository}): ${o.title}`]
  const b = "contract" in o ? o.intervention : o.attention
  if (b) {
    const since = b.heldSince ? ` since ${b.heldSince}` : ""
    rows.push(`  ${b.ref} (${b.handler ?? "unassigned"}${since}) · Question: ${b.question}`)
    if (b.recommendation) rows.push(`  Recommendation: ${b.recommendation}`)
  } else rows.push(`  ${o.progress}`)
  return rows
}

function list(result: Overview & Notices) {
  const rows = result.objectives.flatMap(objective)
  if (!rows.length) rows.push("No open objectives.")
  rows.push(...notices(result))
  for (const { objective, text } of result.accounts) rows.push(`Pending account #${objective}: ${text}`)
  for (const { name, repository, error } of result.cleanup as { name: string; repository: string; error: string }[])
    rows.push(`Cleanup failed for ${name} (${repository}): ${error}`)
  return lines(rows)
}

function show(o: Detail) {
  const rows = objective(o)
  rows.push(`Name: ${o.name}`, `Worker: ${o.worker}`, `Reviewer: ${o.reviewer}`)
  if (o.base) rows.push(`Base: ${o.base}`)
  if (o.dependsOn.length && o.state !== "queued") rows.push(`Depends on: ${o.dependsOn.join(", ")}`)
  if (o.lastDecision) rows.push(`Last decision: ${o.lastDecision}`)
  const a = o.assessment
  if (a) {
    if (a.base !== o.base) rows.push(`Assessed base: ${a.base}`)
    rows.push(a.commit ? `Proposed commit: ${a.commit}` : "Assessment: satisfied at base")
    rows.push(`Account: ${a.account}`, `Evidence: ${a.evidence}`)
  }
  rows.push(`Contract: ${o.contract}`)
  return lines(rows)
}

type Receipt = {
  id?: number
  name?: string
  repository?: string
  revision?: number
  session?: string
  handler?: string
  ref?: string
  acknowledged?: number
  reference?: string
  cleared?: string
  replay?: boolean
}

function receipt(action: string, r: Receipt) {
  switch (action) {
    case "attach": return `Attached ${r.session}`
    case "create": return `Queued #${r.id}: ${r.name} (${r.repository})`
    case "subscribe": return `Subscribed to #${r.id}`
    case "acquire":
    case "takeover": return `#${r.id} assigned to ${r.handler} · ${r.ref}`
    case "release": return `#${r.id} unassigned · ${r.ref}`
    case "resolve": return `Resolved question for #${r.id} · revision ${r.revision}`
    case "revise": return `Revised #${r.id} · revision ${r.revision}`
    case "withdraw": return `Withdrawing #${r.id} · revision ${r.revision}`
    case "ack": return `Acknowledged account #${r.acknowledged}`
    case "hold": return `Release hold set: ${r.reference}`
    case "clear-hold": return `Cleared release hold ${r.cleared}`
    case "retry-cleanup": return `Cleanup retry requested for ${r.name} (${r.repository})`
    case "report": return `Report accepted for #${r.id} (${r.repository})`
    default: return `${action} succeeded`
  }
}

export function print(action: string, result: Status | Overview | Detail | Receipt, json: boolean) {
  if (json) return console.log(JSON.stringify(result))
  if ("workspace" in result) return console.log(status(result))
  if ("objectives" in result) return console.log(list(result))
  if ("contract" in result) return console.log(show(result))
  const prefix = result.replay ? "Replayed: " : ""
  console.log(lines([prefix + receipt(action, result)]))
}
