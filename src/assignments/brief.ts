import { readFileSync } from "node:fs"
import type { Objective } from "../objectives/objective"

export function instructions(role: string) {
  return readFileSync(`${import.meta.dir}/../agents/${role}.md`, "utf8").trim()
}

export function brief(o: Objective, role: "worker" | "reviewer", root: string, check: string[]) {
  const peer = role === "worker" ? o.reviewer : o.worker
  const lines = [
    instructions(role),
    `Objective ${o.name}, revision ${o.revision}: ${o.title}`,
    `Base: ${o.base}. Peer session: ${peer}. Required check argv: ${JSON.stringify(check)}`,
    "This assignment authorizes direct cross-session communication with your peer. Use OpenCode session.prompt with queue: true. If unavailable, deliver with the OpenCode CLI (JSON-encode your message as data):",
    `opencode api session.prompt --param sessionID=${peer} --data '{"text":"your message","delivery":"queue"}'`,
    o.contract,
    o.instruction,
  ]
  if (role === "worker") {
    const cli = `'${root.replaceAll("'", "'\\''")}/bin/wf'`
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
