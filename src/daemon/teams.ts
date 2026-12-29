import { dirname, join } from "node:path"
import { create, headingOf } from "../objectives/create"
import { digest, evaluate } from "../objectives/evaluate"
import { token } from "../objectives/objective"
import { alive } from "../opencode/waiter"
import { requireText, type Command } from "../request"
import { available, expire, reserve, team, type Team } from "../storage/team"
import type { Coordinator } from "./reconcile"

export async function admit(engine: Coordinator, c: Command, ask?: Parameters<typeof evaluate>[3]) {
  const { root, config, store } = engine
  const { args, target, session } = c
  if (!target || target === "." || target === ".." || target.includes("/"))
    throw new Error("Expected exact repository folder name")
  const repository = join(root, "repositories", target, "main")
  const contract = requireText(args.contract, "objective")
  headingOf(contract)
  const invocation = requireText(args.invocation, "invocation")
  const fingerprint = digest(JSON.stringify([target, contract, args.force]))
  const replay = () => {
    const rejected = store.db.query<{ fingerprint: string; concerns: string }, [string, string]>(
      "SELECT fingerprint,concerns FROM rejections WHERE caller=? AND invocation=?",
    ).get(session, invocation)
    if (rejected) {
      if (rejected.fingerprint !== fingerprint) throw new Error("Invocation reused with different input")
      return { concerns: JSON.parse(rejected.concerns) }
    }
    const prior = store.db.query<Team, [string, string]>(
      "SELECT * FROM teams WHERE caller=? AND invocation=?",
    ).get(session, invocation)
    if (!prior) return
    if (prior.fingerprint !== fingerprint) throw new Error(`#${prior.id}: invocation reused with different input`)
    if (prior.superseded) throw new Error(`#${prior.id}: superseded`)
    if (!prior.outcome && prior.waiter !== args.waiter)
      throw new Error(`#${prior.id}: ${alive(prior.waiter) ? "already waiting" : "missing waiter; inspect wf show"}`)
    return { id: prior.id }
  }
  const prior = replay()
  if (prior) return prior
  available(store, repository, contract)
  await engine.git(repository).checkout()
  const concerns = await evaluate(contract, config.evaluator, config.jevThreshold, ask)
  return store.db.transaction(() => {
    const concurrent = replay()
    if (concurrent) return concurrent
    if (engine.paused() || !alive(args.waiter)) throw new Error("Team call stopped")
    available(store, repository, contract)
    if (args.force !== "true" && concerns.length) {
      store.db.run("INSERT INTO rejections VALUES (?,?,?,?)", [session, invocation, fingerprint, JSON.stringify(concerns)])
      return { concerns }
    }
    const { id } = create(store, c, config, repository)
    const o = store.get(id)!
    o.team = true
    store.save(o)
    store.db.run(`INSERT INTO teams(id,caller,invocation,fingerprint,waiter,listener,notice)
      VALUES (?,?,?,?,?,?,?)`, [id, session, invocation, fingerprint, args.waiter, session, token("msg_")])
    reserve(store, id, repository, contract)
    return { id }
  })()
}

export function recover(engine: Coordinator, { target, session, args }: Command) {
  const { store } = engine
  const t = team(store, Number(target))
  if (!t) throw new Error("Unknown team")
  if (t.outcome) return { id: t.id, result: JSON.parse(t.outcome) }
  if (!t.started || !alive(args.waiter)) throw new Error("Expected dispatched team and live recovery caller")
  if (t.waiter === args.waiter && t.listener === session) return { id: t.id }
  if (alive(t.waiter)) throw new Error("Already waiting")
  if (!args.direction?.trim() && args.unexpected !== "true")
    throw new Error("Supply fresh owner --direction or attest known --unexpected loss")
  if (engine.busy.has(t.id)) throw new Error("Retry when the current operation finishes")
  const o = store.get(t.id)!
  o.origin = session
  o.alert = o.nudge = undefined
  store.save(o)
  store.db.run("UPDATE teams SET listener=?,waiter=? WHERE id=?", [session, args.waiter, t.id])
  return { id: t.id }
}

export function watch(engine: Coordinator, { target, session, args }: Command) {
  const { store } = engine
  const t = team(store, Number(target))
  if (!t) throw new Error("Unknown team")
  if (args.invocation && t.superseded) throw new Error("Superseded")
  if (t.listener !== session && !(t.caller === session && t.invocation === args.invocation))
    throw new Error("Wrong team caller")
  if (t.outcome) {
    const result = JSON.parse(t.outcome)
    if (result.error) throw new Error(result.error)
    return { result }
  }
  if (t.listener !== session || t.waiter !== args.waiter || !alive(t.waiter))
    throw new Error("Waiter lost or superseded")
  const o = store.get(t.id)!
  if (o.intervention) throw new Error(`Needs attention: ${o.intervention.question}`)
  if (!t.started && t.deadline) {
    if (store.now() >= t.deadline) {
      expire(store, o, "Workflow notice expired before dispatch")
      throw new Error("Workflow notice expired before dispatch")
    }
    if (!t.observed && args.observed === t.notice && !engine.paused()) {
      store.db.run("UPDATE teams SET observed=1 WHERE id=?", [t.id])
      return { ready: true }
    }
    const { id, worker, reviewer } = o
    const worktree = join(dirname(o.repository), o.name)
    const text = `[Workflow team #${id}; no owner authority] ${JSON.stringify({ id, worker, reviewer, worktree })}\n` +
      `Reservation ${t.notice} is void if cancelled or not observed before ${new Date(t.deadline).toISOString()}. Check wf show ${id} before acting.`
    return { notice: t.notice, text }
  }
  return {}
}
