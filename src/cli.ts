#!/usr/bin/env bun
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { print } from "./output"
import { caller, prepareDirectory, root, socket } from "./settings"
import { connect, control, launch, log, resume, stopped } from "./daemon/control"

const help = `Usage: ./bin/wf COMMAND [objective] [flags]

start | stop                        Resume or persistently pause coordination
daemon                              Start in foreground (one per workspace)
status | list | show ID             Inspect the workspace
attach --authorized "basis"         Register the current orchestrator
create --repository PATH --file FILE --title TITLE --authorized "owner instruction" [--after 1,2] [--force]
subscribe ID                        Follow another objective
acquire ID --ref REF                Take an unassigned question
release ID --ref REF                Relinquish an intervention
takeover ID --ref REF --authorized "owner direction"
resolve ID --ref REF --decision TEXT --basis TEXT [--takeover --authorized TEXT]
  --file revised.md --authorized TEXT [--force]   Adopt amended contract
  --retry                               Retry without changing the contract
revise ID --revision N --file FILE --authorized TEXT [--ref REF] [--force]
withdraw ID --revision N --authorized TEXT [--ref REF]
ack ID --shown TEXT                 Acknowledge a previously shown account
hold --reason TEXT | clear-hold REF --evidence TEXT
retry-cleanup NAME
report ID --round TOKEN ...         Worker only; follow assignment instructions

Add --json for complete command results. Use show ID for the full contract.
--repository requires the exact absolute path to repositories/<folder>/main.

Jev automatically checks submitted contracts. Rejections list only the concerns.
Try without --force first. Revise where possible; --force overrides quality findings only.

For every workflow record mutation supply --request ID. Reuse it only for identical retries.
Mutations use OPENCODE_SESSION_ID. Only the context hook accepts --session.
Use --file - to read the contract from standard input.`

async function run() {
  const [action, ...argv] = process.argv.slice(2)
  if (!action || ["help", "--help", "-h"].includes(action)) return console.log(help)
  if (action === "stop" || action === "start") {
    await control(action)
    if (action === "start") await connect(action)
    const state = action === "stop" ? "stopped" : "running"
    return print(action, { workspace: root, state, log }, argv.includes("--json"))
  }
  if (stopped()) {
    if (action === "status")
      return print(action, { workspace: root, state: "stopped", message: resume, log }, argv.includes("--json"))
    throw new Error(resume)
  }
  if (action === "daemon") {
    prepareDirectory()
    return launch(action)
  }
  const options: Record<string, { type: "string" | "boolean" }> = {}
  for (const key of "session received repository request file title after authorized ref decision basis revision reason evidence shown round commit satisfied base account question recommendation".split(
    " ",
  ))
    options[key] = { type: "string" }
  for (const key of ["approved", "takeover", "retry", "force"]) options[key] = { type: "boolean" }
  if (action !== "context") options.json = { type: "boolean" }
  const { values: { json, ...values }, positionals } = parseArgs({ args: argv, allowPositionals: true, options })
  if (positionals.length > 1) throw new Error("Unexpected positional arguments; see ./bin/wf help")
  const args = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)]))
  if (args.received !== undefined && (action !== "context" || !/^[1-9]\d*$/.test(args.received)))
    throw new Error("--received is reserved for context injection")
  if (args.session && action !== "context")
    throw new Error("--session is reserved for context injection")
  const session = args.session ?? caller
  delete args.session
  if (args.file) {
    args.contract = args.file === "-" ? await Bun.stdin.text() : readFileSync(args.file, "utf8")
    delete args.file
  }
  if (args.force && !(["create", "revise", "resolve"].includes(action) && args.contract !== undefined))
    throw new Error("--force requires create, revise or resolve with --file")
  if (!(await connect(action))) return
  const response = await fetch("http://localhost/", {
    unix: socket,
    method: "POST",
    body: JSON.stringify({ action, session, target: positionals[0] ?? "", args }),
    signal: AbortSignal.timeout(action === "context" ? 1500 : 80000),
  })
  const { result, error } = await response.json()
  if (!response.ok) throw new Error(error ?? "Daemon rejected request")
  if (action === "context") process.stdout.write(result)
  else print(action, result, json === true)
}

run().catch((error) => {
  if (process.argv[2] === "context") return
  console.error(error.message)
  if (process.argv[2] === "status") console.error(`Workspace: ${root}; daemon log: ${log}`)
  process.exitCode = 1
})
