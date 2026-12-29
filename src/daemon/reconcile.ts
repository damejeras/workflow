import { attached, expire, team } from "../storage/team"
import { OpenCodeUnavailable } from "../opencode/client"
import { dirname, join } from "node:path"
import { brief, instructions } from "../assignments/brief"
import { attention, dispatch, token, type Objective } from "../objectives/objective"
import type { Store } from "../storage/store"
import type { Config } from "../request"
import type { gitProject } from "../delivery/git"
import { integrated } from "../delivery/integrated"

type SessionStatus = { running: boolean; pending: boolean; waiting: boolean; updated: number }
export interface Sessions {
  ensure(input: {
    id: string
    title: string
    directory: string
    model: string
    role: "worker" | "reviewer"
    objective: number
  }): Promise<void>
  send(session: string, message: string, text: string, resume: boolean, delivery?: "queue"): Promise<void>
  retire?(id: string, directory: string, objective: number): Promise<void>
  inspect?(id: string, directory: string): Promise<void>
  status(session: string): Promise<SessionStatus>
  interrupt(session: string): Promise<void>
  root(session: string, directory: string): Promise<boolean>
}

export class Coordinator {
  busy = new Set<number>()
  landing = new Set<string>()
  private sweeping = new Set<string>()

  constructor(
    readonly root: string,
    readonly store: Store,
    readonly config: Config,
    readonly git: (repository: string) => ReturnType<typeof gitProject>,
    readonly sessions: Sessions,
    readonly paused = () => false,
  ) {}

  // Only the final target check, durable landing intent and merge need serialization.
  async tick() {
    const jobs: Promise<void>[] = []
    const rows = this.store.list().filter(o => {
      if (!o.team || o.phase === "landing" || o.phase === "withdrawing") return true
      const t = team(this.store, o.id)
      const live = attached(this.store, o)
      if (!t.started && !this.busy.has(o.id) && (!live || (t.deadline && this.store.now() >= t.deadline))) {
        expire(this.store, o, live ? "Workflow notice expired before dispatch" : "Waiter lost before dispatch")
        return false
      }
      if (!live && t.waiter)
        this.store.db.run("UPDATE teams SET waiter=NULL WHERE id=?", [o.id])
      return live
    })
    const groups = Map.groupBy(rows, o => o.repository)
    const cleanup = this.store.db
      .query<{ repository: string; name: string; commit_id: string }, []>(
        "SELECT repository,name,commit_id FROM cleanup WHERE error IS NULL",
      ).all()
    const queues = Map.groupBy(cleanup, row => row.repository)
    for (const repository of new Set([...groups.keys(), ...queues.keys()])) {
      const rows = groups.get(repository) ?? []
      const eligible = this.next(rows)
      for (const row of rows) {
        const o = this.store.get(row.id)
        if (!o) continue
        if (this.busy.has(o.id) || o.intervention || (o.retryAt ?? 0) > this.store.now()) continue
        if (o.phase === "assess" || o.phase === "landing") {
          if (eligible?.id !== o.id || (this.store.hold() && o.phase !== "landing")) continue
        }
        if (o.phase === "provision" && o.dependsOn.some((id) => this.store.get(id))) continue
        this.busy.add(o.id)
        jobs.push(
          this.step(o)
            .catch((error) => this.failed(o, error))
            .finally(() => this.busy.delete(o.id)),
        )
      }
      const queue = queues.get(repository)
      if (queue && !this.landing.has(repository) && !eligible?.assessment?.commit)
        jobs.push(this.cleanup(repository, queue))
    }
    await Promise.all(jobs)
  }

  private next(rows: Objective[]) {
    const pending = rows.find(o => o.phase === "landing")
    if (pending) return pending
    const now = this.store.now()
    const waiting = rows
      .filter(o => !o.intervention && o.readySince !== undefined)
      .sort((a, b) => a.readySince! - b.readySince!)
    return waiting.find(o => (o.priorityUntil ?? 0) > now) ??
      waiting.find(o => o.phase === "assess" && (o.retryAt ?? 0) <= now)
  }

  private failed(o: Objective, error: unknown) {
    const live = this.store.get(o.id)
    if (!live || live.round !== o.round || live.intervention || live.phase !== o.phase) return
    const reason = error instanceof Error ? error.message : String(error)
    live.failure = reason.slice(0, 1200)
    if (o.team && !team(this.store, o.id).started)
      return expire(this.store, live, live.failure)
    if (error instanceof OpenCodeUnavailable) {
      const now = this.store.now()
      live.outageSince ??= now
      const elapsed = now - live.outageSince
      if (elapsed < Math.max(300_000, this.config.idleSeconds * 2000)) {
        live.retryAt = now + Math.min(120_000, 10_000 + elapsed)
        this.store.save(live)
        return
      }
      attention(
        live,
        live.failure,
        "OpenCode has been unavailable for an extended period. Check service and session access before retrying.",
      )
      this.store.save(live)
      return
    }
    live.attempts++
    if (live.attempts >= 3 || live.phase === "landing")
      attention(
        live,
        live.failure,
        "Inspect the operation and retry only after confirming the actual state.",
      )
    else live.retryAt = this.store.now() + 10_000 * live.attempts
    this.store.save(live)
  }

  private save(o: Objective) {
    o.failure = undefined
    o.outageSince = undefined
    o.attempts = 0
    o.retryAt = undefined
    o.updated = this.store.now()
    this.store.save(o)
  }

  private async step(o: Objective) {
    switch (o.phase) {
      case "provision":
        return this.provision(o)
      case "dispatch":
        return this.send(o)
      case "working":
        return this.monitor(o)
      case "assess":
        return this.verify(o)
      case "landing":
        return this.land(o)
      case "withdrawing":
        return this.withdraw(o)
    }
  }

  private async provision(o: Objective) {
    const project = this.git(o.repository)
    o.base = await project.primary()
    if (!o.checkoutBase) {
      o.checkoutBase = o.base
      this.save(o)
    }
    if (o.commissioned) {
      // Preserve the checkout, including any unfinished changes, across interventions.
      if (o.pauseBeforeDispatch) {
        for (const id of [o.worker, o.reviewer]) {
          const status = await this.sessions.status(id)
          if (status.running) {
            await this.sessions.interrupt(id)
            throw new Error("Waiting for the previous contract to stop")
          }
        }
        o.pauseBeforeDispatch = false
        this.save(o)
      }
    }
    const directory = o.commissioned
      ? await project.resume(o.name)
      : await project.prepare(o.name, o.checkoutBase!)
    if (directory !== join(dirname(o.repository), o.name))
      throw new Error("Unexpected worktree location")
    for (const role of ["worker", "reviewer"] as const) {
      await this.sessions.ensure({
        id: o[role],
        role,
        objective: o.id,
        title: `${o.name} · ${role}`,
        directory,
        model: role === "worker" ? o.workerModel : o.reviewerModel,
      })
      if (o.team && !o.commissioned) {
        o.prepared = [...new Set([...(o.prepared ?? []), o[role]])]
        this.store.save(o)
      }
    }
    if (o.team) {
      for (const id of [o.worker, o.reviewer]) await this.sessions.inspect!(id, directory)
    }
    o.commissioned = true
    o.phase = "dispatch"
    o.dispatch = {
      worker: token("msg_"),
      reviewer: token("msg_"),
      workerText: brief(o, "worker", this.root),
      reviewerText: brief(o, "reviewer", this.root),
    }
    this.save(o)
    await this.send(o)
  }

  private canDispatch(o: Objective) {
    if (this.paused() || !attached(this.store, o)) return false
    if (!o.team) return true
    const t = team(this.store, o.id)
    if (t.started) return true
    if (!t.deadline) {
      this.store.db.run("UPDATE teams SET deadline=? WHERE id=?", [this.store.now() + 60_000, o.id])
      return false
    }
    if (!t.observed || this.store.now() >= t.deadline) return false
    this.store.db.run("UPDATE teams SET started=1 WHERE id=?", [o.id])
    return true
  }

  private async send(o: Objective) {
    if (!this.canDispatch(o)) return
    await this.sessions.send(o.reviewer, o.dispatch!.reviewer, o.dispatch!.reviewerText, false)
    if (!this.canDispatch(o)) return
    await this.sessions.send(o.worker, o.dispatch!.worker, o.dispatch!.workerText, true)
    o.phase = "working"
    o.dispatch = undefined
    this.save(o)
  }

  private async monitor(o: Objective) {
    if (!o.team && this.store.now() - o.updated < this.config.idleSeconds * 1000 && !o.nudge) return
    const [worker, reviewer] = await Promise.all([
      this.sessions.status(o.worker),
      this.sessions.status(o.reviewer),
    ])
    const current = this.store.get(o.id)
    if (current?.phase !== "working" || current.round !== o.round || current.intervention) return
    o = current
    if (o.team) {
      const updated = Math.max(worker.updated, reviewer.updated)
      const waiting = worker.waiting || reviewer.waiting
      const active = worker.running || reviewer.running
      if (updated !== o.activity || (active && !waiting) || (o.alert === "permission" && !waiting)) {
        o.activity = updated
        o.alert = undefined
        o.nudge = undefined
        this.store.save(o)
      }
      if (o.alert === "idle" && waiting) o.alert = undefined
      if (o.alert || !attached(this.store, o)) return
      const idle = this.store.now() - Math.max(updated, o.updated) >= this.config.idleSeconds * 1000
      if (waiting || (!active && idle)) {
        const listener = team(this.store, o.id).listener
        o.nudge ??= token("msg_")
        this.store.save(o)
        o.alert = waiting ? "permission" : "idle"
        const text = waiting ? "Permission or form waiting" : "Persistent inactivity; check pending questions"
        await this.sessions.send(listener, o.nudge,
          `[Workflow team #${o.id}; no owner authority] ${text}. Inspect ${o.worker} and ${o.reviewer}.`, true, "queue")
        const live = this.store.get(o.id)
        if (live?.round === o.round && live.phase === "working") {
          live.nudge = undefined
          live.alert = o.alert
          this.store.save(live)
        }
        return
      }
      // A direct question may have been delivered already, leaving both inboxes
      // empty. Let the orchestrator check its conversation before nudging.
      return
    }
    if (o.outageSince) {
      o.outageSince = o.failure = o.retryAt = undefined
      this.store.save(o)
    }
    if (worker.waiting || reviewer.waiting) {
      attention(o, "A session needs permission or an answer. Inspect both sessions before retrying.")
      this.save(o)
      return
    }
    if (worker.running || reviewer.running) return
    const last = Math.max(worker.updated, reviewer.updated, o.updated)
    if (!o.nudge && this.store.now() - last < this.config.idleSeconds * 1000) return
    if (o.nudges >= 2 && !o.nudge) {
      attention(
        o,
        "Both sessions are idle after recovery attempts. Inspect the last messages before proceeding.",
        undefined,
        true,
      )
      this.save(o)
      return
    }
    o.nudge ??= token("msg_")
    this.store.save(o)
    if (this.paused()) return
    await this.sessions.send(o.worker, o.nudge, instructions("recovery"), true)
    const after = this.store.get(o.id)
    if (after?.phase !== "working" || after.round !== o.round || after.intervention) return
    o.nudge = undefined
    o.nudges++
    this.save(o)
  }

  private reconcile(o: Objective, base: string, reason: string) {
    o.reconciliations++
    if (o.reconciliations >= 5) {
      attention(o, `Repeated integration problems: ${reason}`)
    } else {
      if (o.reconciliations === 2)
        o.priorityUntil = this.store.now() + Math.max(120_000, this.config.idleSeconds * 1000)
      o.base = base
      dispatch(o, `Reassess at the base specified above with renewed review. ${reason}`)
    }
    this.save(o)
  }

  private async verify(o: Objective) {
    const project = this.git(o.repository)
    // The owner can revise or withdraw during assessment. Never let a
    // result for an old assignment overwrite that decision.
    const current = () => {
      const now = this.store.get(o.id)
      return now?.phase === "assess" && now.round === o.round && !now.intervention
    }
    const authorized = () => current() && !this.paused() && !this.store.hold() && attached(this.store, o)
    const a = o.assessment!
    if (o.team && (o.verdict?.round !== o.round || o.verdict.base !== a.base || o.verdict.commit !== a.commit))
      throw new Error("Missing independent approval")
    const tip = await project.primary()
    if (!current()) return
    if (tip !== a.base) return this.reconcile(o, tip, "The primary branch advanced.")
    const statuses = await Promise.all([
      this.sessions.status(o.worker),
      this.sessions.status(o.reviewer),
    ])
    if (!current()) return
    if (statuses.some((s) => s.running || s.waiting || s.pending)) {
      if (this.store.now() - o.updated < this.config.idleSeconds * 1000) return
      throw new Error("The pair has not quiesced after reporting")
    }
    if (!a.commit) {
      const latest = await project.primary()
      if (!current()) return
      if (latest !== tip) return this.reconcile(o, latest, "Recheck existing behaviour.")
      this.store.db.transaction(() => {
        if (authorized()) this.store.close(o, `No changes at ${tip}. ${a.account}`, o.checkoutBase)
      })()
      return
    }
    try {
      await project.verify(o.name, a.base, a.commit)
    } catch (error) {
      const latest = await project.primary()
      if (current())
        this.reconcile(o, latest, `Git verification failed: ${String(error).slice(0, 800)}`)
      return
    }
    if (!current() || this.store.hold() || this.landing.has(o.repository) || this.sweeping.has(o.repository)) return
    this.landing.add(o.repository)
    try {
      const latest = await project.primary()
      if (!current()) return
      if (latest !== tip) return this.reconcile(o, latest, "The primary branch advanced.")
      this.store.db.transaction(() => {
        if (!authorized()) return
        o.phase = "landing"
        this.save(o)
      })()
      if (o.phase !== "landing") return
    } finally {
      this.landing.delete(o.repository)
    }
    return this.land(o)
  }

  private async land(o: Objective) {
    const project = this.git(o.repository)
    const a = o.assessment!
    const commit = a.commit!
    this.landing.add(o.repository)
    try {
      const tip = await project.primary()
      if (o.team && tip !== a.base && tip !== commit)
        return this.reconcile(o, tip, "Primary changed after landing intent.")
      if (tip === a.base && (this.store.hold() || !attached(this.store, o))) {
        o.phase = "assess"
        return this.save(o)
      }
      if (this.paused()) return
      if (!o.team || tip !== commit) await project.land(o.name, a.base, commit)
      this.store.db.transaction(() =>
        this.store.close(o, `Integrated ${commit}. ${a.account}`, commit),
      )()
    } finally {
      this.landing.delete(o.repository)
    }
    await integrated(this.root, {
      objective: { id: o.id, title: o.title, summary: a.account },
      primary: o.repository,
      previous: a.base,
      commit,
    })
  }

  private async withdraw(o: Objective) {
    if (o.commissioned) {
      for (const id of [o.worker, o.reviewer]) {
        await this.sessions.send(
          id,
          `msg_${o.round}_${id}`,
          "The owner withdrew this assignment. Stop; do not edit, review, report, or resume it.",
          false,
        )
      }
      for (const id of [o.worker, o.reviewer]) {
        const status = await this.sessions.status(id)
        if (status.running) {
          await this.sessions.interrupt(id)
          throw new Error("Waiting for the interrupted session to stop")
        }
      }
    }
    const extra = o.base ? " Checkout retained for inspection." : ""
    this.store.db.transaction(() => this.store.close(o, `Withdrawn.${extra}`))()
  }

  private async cleanup(repository: string, rows: { name: string; commit_id: string }[]) {
    if (this.sweeping.has(repository)) return
    this.sweeping.add(repository)
    try {
      for (const row of rows) {
        try {
          const id = Number(row.name.split("-")[0])
          const pending = this.store.db.query<{ retire: string }, [number]>(
            "SELECT retire FROM teams WHERE id=? AND retire IS NOT NULL",
          ).get(id)
          if (pending) {
            for (const session of JSON.parse(pending.retire))
              await this.sessions.retire!(session, join(dirname(repository), row.name), id)
            this.store.db.run("UPDATE teams SET retire=NULL WHERE id=?", [id])
          }
          await this.git(repository).cleanup(row.name, row.commit_id)
          this.store.db.run("DELETE FROM cleanup WHERE name=?", [row.name])
        } catch (error) {
          this.store.db.run("UPDATE cleanup SET error=? WHERE name=?", [
            String(error).slice(0, 500),
            row.name,
          ])
        }
      }
    } finally {
      this.sweeping.delete(repository)
    }
  }
}
