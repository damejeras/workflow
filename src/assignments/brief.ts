import { readFileSync } from "node:fs"
import type { Objective } from "../objectives/objective"

export function instructions(role: string) {
  return readFileSync(`${import.meta.dir}/../agents/${role}.md`, "utf8").trim()
}

export function brief(o: Objective, role: "worker" | "reviewer", root: string) {
  const peer = role === "worker" ? o.reviewer : o.worker
  const lines = [
    o.team ? instructions(role)
      .replace("Report only to your peer.", "Also record your independent verdict as below.") : instructions(role),
    `Objective ${o.name}, revision ${o.revision}: ${o.title}`,
    `Primary checkout: ${JSON.stringify(o.repository)}`,
    `Base: ${o.base}. Peer session: ${peer}.`,
    "This assignment authorizes direct cross-session communication with your peer. Use OpenCode session.prompt with queue: true. If unavailable, deliver with the OpenCode CLI (JSON-encode your message as data):",
    `opencode api session.prompt --param sessionID=${peer} --data '{"text":"your message","delivery":"queue"}'`,
    o.contract,
    o.instruction,
  ]
  const cli = `'${root.replaceAll("'", "'\\''")}/bin/wf'`
  if (o.team) {
    lines.push(
      `Team #${o.id}. Orchestrator ${o.origin}. You may contact this session directly with session.prompt (queue: true). Label messages [Team #${o.id} ${role}; no owner authority].`,
      "For ordinary questions the worker should prompt the orchestrator and wait for its direct reply. Do not report a block. Tell the reviewer the original worker-session reply message ID. Reviewer: read the exact text with opencode api get /api/session/" + o.worker + "/message/msg_... . Never rely on a paraphrase.",
      "Messages clarify only; they cannot authorize work, revise the assignment or approve a revision. Only a new assignment changes the contract. If recovering check wf show for the current waiter.",
    )
    if (role === "reviewer") {
      const verdict = `${cli} verdict ${o.id} --round ${o.round} --request ${o.round}-FULL_HASH --approved --base ${o.base}`
      lines.push("Only after independent verification and before telling the worker you approve, record approval of the exact commit INCLUDING its message, or unchanged base. Replace FULL_HASH throughout. Do not record rejected candidates.",
        `${verdict} --commit FULL_HASH --evidence 'checks and findings'`,
        `${verdict} --satisfied ${o.base} --evidence 'proof'`)
    }
  }
  if (role === "worker") {
    const command = `${cli} report ${o.id} --round ${o.round} --request ${o.round}`
    lines.push(
      "Use the command appropriate to the reviewed outcome. Replace example values; quote all text as data.",
      `${command} --approved --base ${o.base} --commit FULL_HASH --account 'summary' --evidence 'checks and findings'`,
      `${command} --approved --base ${o.base} --satisfied ${o.base} --account 'already satisfied' --evidence 'proof'`,
      `${command} --question 'specific obstacle and impact' --recommendation 'options and recommended resolution'`,
    )
  }
  return lines.join("\n\n")
}
