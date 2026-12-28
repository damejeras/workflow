import { log } from "./control"
import { mutation } from "../commands"
import { find, describe, requireText, type Command } from "../request"
import { checkQuality, digest, evaluate } from "../objectives/evaluate"
import { snapshot } from "../objectives/objective"
import { render } from "../view/render"
import { context, overview } from "./context"
import type { Coordinator } from "./reconcile"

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
    if (action !== "create" && args.repository !== undefined)
      throw new Error("--repository is fixed at creation")
    if (action === "context") {
      if (args.received !== undefined) {
        store.db.run(
          "UPDATE events SET injected=1 WHERE session=? AND injected=0 AND message IS NOT NULL AND id<=?",
          [session, Number(args.received)],
        )
        return ""
      }
      return context(store, session)
    }
    if (action === "list") return { ...overview(store), viewError: this.viewError }
    if (action === "show") return describe(find(store, target))
    if (action === "status")
      return { workspace: root, state: "running", pid: process.pid, log, viewError: this.viewError, hold: store.hold() }
    if (!/^ses_[a-zA-Z0-9_-]+$/.test(session)) throw new Error("Run in OpenCode or supply --session")
    if (action === "attach") {
      requireText(args.authorized, "--authorized (owner request to register this root)")
      if (!(await sessions.root(session, root)))
        throw new Error("Expected an independent owner-facing workspace session")
    }
    const submission = action === "create" || action === "revise" ||
      (action === "resolve" && args.contract !== undefined)
    if (args.force !== undefined && !submission)
      throw new Error("--force applies only to create, revise and resolve with --file")
    if (action === "evaluate") {
      if (!store.registered(session)) throw new Error("Attach your session first")
      const contract = requireText(args.contract, "--file")
      const evaluation = await evaluate(contract, config.evaluator, config.jevThreshold, this.ask)
      return { digest: digest(contract), ...evaluation }
    }
    const change = mutation(store, c, config)
    if (submission) {
      const prior = change.replay()
      if (prior) return prior
      if (!store.registered(session)) throw new Error("Attach this owner-facing session first")
      const contract = requireText(args.contract, "--file")
      try {
        if (action === "create")
          await this.engine.git(requireText(args.repository, "--repository")).checkout()
        const evaluation = await evaluate(contract, config.evaluator, config.jevThreshold, this.ask)
        if (args.force !== "true") checkQuality(evaluation)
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
      !["report", "subscribe", "ack"].includes(action)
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
