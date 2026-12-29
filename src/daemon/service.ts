import { admit, recover, watch } from "./teams"
import { join } from "node:path"
import { log } from "./control"
import { mutation } from "../commands"
import { find, describe, requireText, type Command } from "../request"
import { evaluate } from "../objectives/evaluate"
import { snapshot } from "../objectives/objective"
import { render } from "../view/render"
import { overview } from "./context"
import type { Coordinator } from "./reconcile"
import { Inbox } from "./inbox"
import { create } from "../objectives/create"
import { intervene } from "../interventions/resolve"

export class Service {
  readonly inbox: Inbox
  viewError?: string

  constructor(
    readonly engine: Coordinator,
    readonly ask?: Parameters<typeof evaluate>[3],
  ) {
    this.inbox = new Inbox(engine.store, engine.paused)
  }

  publish() {
    try {
      render(this.engine.root, this.engine.store.list().map(snapshot))
      this.viewError = undefined
    } catch (error) {
      this.viewError = String(error)
      console.error("ERROR: cannot publish objective tree", this.viewError)
    }
  }

  async handle(c: Command, signal?: AbortSignal) {
    const { store, root, sessions, config, busy } = this.engine
    const { action, target, session, args } = c
    if (args.repository !== undefined)
      throw new Error("--repository is fixed at creation")
    if (args.follow !== undefined && (action !== "show" || args.follow !== "true"))
      throw new Error("Use show ID --follow")
    // Retired commands must not replay old receipts during an upgrade.
    if (["attach", "subscribe", "acquire", "release", "takeover", "create", "resolve", "context"].includes(action))
      throw new Error(`Unknown operation: ${action}`)
    if (args.takeover !== undefined) throw new Error("Unknown option --takeover")
    if (action === "list") return { ...overview(store), viewError: this.viewError }
    if (action === "show" && args.follow === undefined) return describe(find(store, target), store)
    if (action === "status")
      return { workspace: root, state: "running", pid: process.pid, log, viewError: this.viewError, hold: store.hold() }
    if (!/^ses_[a-zA-Z0-9_-]+$/.test(session)) throw new Error("Run in OpenCode")
    const submission = action === "team" || action === "delegate" || action === "revise"
    if (args.force !== undefined && !submission)
      throw new Error("--force applies only to delegate and revise")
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
    if (action === "show") {
      await requireRoot()
      return store.db.transaction(() => {
        const o = find(store, target)
        store.subscribe(session, o.id)
        return { ...describe(o, store), following: true }
      })()
    }
    const screen = async () => {
      const contract = requireText(args.contract, "contract")
      const concerns = await evaluate(contract, config.evaluator, config.jevThreshold, this.ask)
      if (args.force !== "true" && concerns.length) throw new Error(concerns.join("\n"))
    }
    if (["receive", "respond", "delegate"].includes(action)) {
      if (args.request !== undefined) throw new Error("Unexpected --request")
      if (action === "receive") return this.inbox.receive(session, requireRoot, signal)
      await requireRoot()
      let result
      if (action === "respond") {
        result = store.db.transaction(() => intervene(store, c))()
      } else {
        if (!target || target === "." || target === ".." || target.includes("/"))
          throw new Error("Expected exact repository folder name")
        const repository = join(root, "repositories", target, "main")
        await this.engine.git(repository).checkout()
        await screen()
        result = store.db.transaction(() => create(store, c, config, repository))()
      }
      this.publish()
      return result
    }
    const change = mutation(store, c)
    const prior = change.replay()
    if (prior) return prior
    if (action !== "report" && action !== "verdict") await requireRoot()
    if (submission) {
      try {
        await screen()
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
      const prior = submission && change.replay()
      if (prior) return prior
      throw new Error("Objective operation in flight; retry the same request shortly")
    }
    const result = change.commit()
    this.publish()
    return result
  }
}
