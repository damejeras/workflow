import { log } from "./control"
import { mutate } from "../commands"
import { find, describe, requireText, type Command } from "../request"
import { digest, evaluate } from "../objectives/evaluate"
import { snapshot } from "../objectives/objective"
import { render } from "../view/render"
import { context, overview } from "./context"
import type { Coordinator } from "./reconcile"

export class Service {
  viewError?: string

  constructor(
    readonly engine: Coordinator,
    readonly evaluateText = evaluate,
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
    if (action === "context") return context(store, session)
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
    if (action === "evaluate") {
      if (!store.registered(session)) throw new Error("Attach your session first")
      const contract = requireText(args.contract, "--file")
      const answers = await this.evaluateText(contract, config.evaluator)
      const key = digest(contract)
      store.db.run("INSERT OR IGNORE INTO evaluations VALUES (?,?)", [key, session])
      return { digest: key, answers }
    }
    if (this.engine.landing && ["hold", "clear-hold"].includes(action))
      throw new Error("Local integration in progress; retry after it finishes")
    const changingAssessment =
      ["withdraw", "revise"].includes(action) && store.get(Number(target))?.phase === "assess"
    if (
      busy.has(Number(target)) &&
      !changingAssessment &&
      !["report", "subscribe", "ack"].includes(action)
    )
      throw new Error("Objective operation in flight; retry the same request shortly")
    const result = mutate(store, c, config)
    this.publish()
    return result
  }
}
