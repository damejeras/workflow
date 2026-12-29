import { admit, recover, watch } from "./teams"
import { log } from "./control"
import { mutation } from "../commands"
import { find, describe, requireText, type Command } from "../request"
import { evaluate } from "../objectives/evaluate"
import { snapshot } from "../objectives/objective"
import { render } from "../view/render"
import { overview } from "./context"
import type { Coordinator } from "./reconcile"
import { intervene } from "../interventions/resolve"

export class Service {
  viewError?: string

  constructor(
    readonly engine: Coordinator,
    readonly ask?: Parameters<typeof evaluate>[3],
  ) {}

  publish() {
    try {
      render(this.engine.root, this.engine.store.list().map(snapshot))
      this.viewError = undefined
    } catch (error) {
      this.viewError = String(error)
      console.error("ERROR: cannot publish objective tree", this.viewError)
    }
  }

  async handle(c: Command) {
    const { store, root, sessions, config, busy } = this.engine
    const { action, target, session, args } = c
    if (args.repository !== undefined)
      throw new Error("--repository is fixed at creation")
    for (const option of ["follow", "after", "takeover"])
      if (args[option] !== undefined) throw new Error(`Unknown option --${option}`)
    // Retired commands must not replay old receipts during an upgrade.
    if (["delegate", "receive", "attach", "subscribe", "acquire", "release", "takeover", "create", "resolve", "context"].includes(action))
      throw new Error(`Unknown operation: ${action}`)
    if (action === "list") return { ...overview(store), viewError: this.viewError }
    if (action === "show") return describe(find(store, target), store)
    if (action === "status")
      return { workspace: root, state: "running", pid: process.pid, log, viewError: this.viewError, hold: store.hold() }
    if (!/^ses_[a-zA-Z0-9_-]+$/.test(session)) throw new Error("Run in OpenCode")
    if (args.force !== undefined && action !== "team" && action !== "revise")
      throw new Error("--force applies only to team delegation and revise")
    async function requireRoot() {
      if (!(await sessions.root(session, root)))
        throw new Error("Expected an independent workspace root session")
    }
    if (action === "watch") return watch(this.engine, c)
    if (action === "team" || action === "recover") {
      await requireRoot()
      const result = action === "team" ? await admit(this.engine, c, this.ask) : recover(this.engine, c)
      this.publish()
      return result
    }
    if (action === "respond") {
      if (args.request !== undefined) throw new Error("Unexpected --request")
      await requireRoot()
      const result = store.db.transaction(() => intervene(store, c))()
      this.publish()
      return result
    }
    const change = mutation(store, c)
    const prior = change.replay()
    if (prior) return prior
    if (action !== "report" && action !== "verdict") await requireRoot()
    if (action === "revise") {
      try {
        const contract = requireText(args.contract, "contract")
        const concerns = await evaluate(contract, config.evaluator, config.jevThreshold, this.ask)
        if (args.force !== "true" && concerns.length) throw new Error(concerns.join("\n"))
      } catch (error) {
        // An identical request may have committed while Jev was running.
        const concurrent = change.replay()
        if (concurrent) return concurrent
        throw error
      }
    }
    if (this.engine.landing.size && ["hold", "clear-hold"].includes(action))
      throw new Error("Local integration in progress; retry after it finishes")
    const changingAssessment =
      ["withdraw", "revise"].includes(action) && store.get(Number(target))?.phase === "assess"
    if (
      busy.has(Number(target)) &&
      !changingAssessment &&
      !["report", "verdict", "ack"].includes(action)
    ) {
      const prior = action === "revise" && change.replay()
      if (prior) return prior
      throw new Error("Objective operation in flight; retry the same request shortly")
    }
    const result = change.commit()
    this.publish()
    return result
  }
}
