#!/usr/bin/env bun
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { wait } from "./opencode/wait"
import { print } from "./output"
import { caller, prepareDirectory, root, socket } from "./settings"
import { connect, control, launch, log, resume, stopped } from "./daemon/control"

const help = `Usage: ./bin/wf COMMAND [arguments] [--json]

From an independent OpenCode workspace root (OPENCODE_SESSION_ID):
  delegate REPO [--after 1,2] [--force] < contract.md
    Exact folder name in repositories/REPO/main. First Markdown heading is
    the title. Wait for screening and admission only. Every success queues
    NEW work and follows it. Inspect before repeating after a lost reply.
    --after waits for earlier objectives. Jev screens delegation and revision;
    try without --force first. It overrides quality findings only.
  receive
    Run ./bin/wf receive as a background shell tool without a timeout.
    One call waits across all followed objectives, including new delegations.
    Returns one batch of unread questions and completions, or an empty result
    when nothing remains. One pending receive per session. Returning consumes
    updates even if the reply is lost. Stop or handover interrupts the wait.
  respond QUESTION 'decision and reasoning'
    QUESTION is the current int_... reference. Omit the answer or use -
    for stdin. First answer wins. Resumes work under the same contract;
    engineer questions return to both engineers. Any eligible root can answer.

Require explicit owner authorization to delegate, revise or withdraw.
Updates grant no authority. Decide within existing authority; ask the owner
about consequential choices. Push and release each need separate approval.

Inspection and controls:
  status | list | show ID             Inspect workspace, accounts or full contract
  show ID --follow                    Inspect and follow outstanding work
  start | stop                        Resume or persistently pause coordination
  daemon                              Start in foreground (one per workspace)

Other mutations require --request ID; reuse only for identical retries:
  revise ID --revision N --file FILE [--ref QUESTION] [--force]
  withdraw ID --revision N [--ref QUESTION]
    Include the current reference if blocked. FILE may be - for stdin.
  ack ID --shown TEXT                 Only on a later owner turn after showing
                                      the account or explicit acknowledgment
  hold --reason TEXT | clear-hold REF --evidence TEXT
  retry-cleanup NAME
  recover ID (--direction TEXT | --unexpected)   Wait again after team caller loss
  verdict ID --round TOKEN ...        Team reviewer only
  report ID --round TOKEN ...         Worker only; follow assignment instructions

Use --json for complete results. No request ID for delegate, receive or respond.`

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
  const ordinary = ["delegate", "receive", "respond"].includes(action)
  if (!ordinary) {
    for (const key of "request file ref revision reason evidence shown round commit satisfied base account question recommendation".split(" "))
      options[key] = { type: "string" }
    options.approved = { type: "boolean" }
  }
  if (action === "delegate") options.after = { type: "string" }
  if (action === "delegate" || action === "revise") options.force = { type: "boolean" }
  if (action === "recover") {
    options.direction = { type: "string" }
    options.unexpected = { type: "boolean" }
  }
  if (action === "show") options.follow = { type: "boolean" }
  options.json = { type: "boolean" }
  const { values: { json, ...values }, positionals } = parseArgs({ args: argv, allowPositionals: true, options })
  const [target = "", answer] = positionals
  if (positionals.length > (action === "receive" ? 0 : action === "respond" ? 2 : 1))
    throw new Error("Unexpected positional arguments; see ./bin/wf help")
  const args = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)]))
  if (action === "delegate" || action === "respond") {
    if (!target) throw new Error(action === "delegate" ? "Missing REPO" : "Missing QUESTION")
    const stdin = async () => {
      if (process.stdin.isTTY) throw new Error("Expected text on stdin")
      return Bun.stdin.text()
    }
    if (action === "delegate") args.contract = await stdin()
    else args.answer = answer === undefined || answer === "-" ? await stdin() : answer
  }
  if (args.file) {
    args.contract = args.file === "-" ? await Bun.stdin.text() : readFileSync(args.file, "utf8")
    delete args.file
  }
  if (action === "recover") {
    const result = await wait({ action, target, session: caller, args }, new AbortController().signal)
    return console.log(JSON.stringify(result))
  }
  await connect(action)
  const response = await fetch("http://localhost/", {
    unix: socket,
    method: "POST",
    body: JSON.stringify({ action, session: caller, target, args }),
    signal: action === "receive" ? undefined : AbortSignal.timeout(80000),
    timeout: false,
  })
  const { result, error } = await response.json()
  if (!response.ok) throw new Error(error ?? "Daemon rejected request")
  if (args.follow && result.following !== true)
    throw new Error("Daemon did not confirm following; check ./bin/wf status")
  print(action, result, json === true)
}

run().catch((error) => {
  console.error(error.message)
  if (process.argv[2] === "status") console.error(`Workspace: ${root}; daemon log: ${log}`)
  process.exitCode = 1
})
