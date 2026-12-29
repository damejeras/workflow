import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { attention, type Objective } from "../objectives/objective"

function objective(id: number, body: string): Objective {
  const o = { ...JSON.parse(body), id }
  // Old questions may still carry a claim. Keep the question and its current reference.
  if (o.intervention) {
    delete o.intervention.handler
    delete o.intervention.heldSince
  }
  return o
}

export class Store {
  db: Database
  changed?: () => void

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    const schema = readFileSync(`${import.meta.dir}/schema.sql`, "utf8")
    const events = readFileSync(`${import.meta.dir}/events.sql`, "utf8")
    const inbox = readFileSync(`${import.meta.dir}/inbox.sql`, "utf8")
    const expected = new Database(":memory:")
    try {
      expected.exec(schema)
      const version = (db: Database) =>
        db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version
      const shape = (db: Database) =>
        JSON.stringify(db.query("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name").all())
      expected.exec(events)
      const legacy = shape(expected)
      expected.exec(inbox)
      const previous = shape(expected)
      const team = readFileSync(`${import.meta.dir}/team.sql`, "utf8")
      expected.exec(team)
      if (version(this.db) !== 0 || version(expected) !== 0)
        throw new Error("Unsupported workflow state version; expected 0")
      const actual = shape(this.db)
      if (actual !== "[]" && actual !== legacy && actual !== previous && actual !== shape(expected))
        throw new Error("Incompatible workflow state schema")
      if (actual !== shape(expected))
        this.db.transaction(() => {
          if (actual === "[]") {
            this.db.exec(schema)
            this.db.exec(events)
          }
          if (actual !== previous) this.db.exec(inbox)
          this.db.exec(team)
        })()
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    } catch (error) {
      this.db.close()
      throw error
    } finally {
      expected.close()
    }
  }

  now() {
    return this.db
      .query<{ time: number }, []>("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS time")
      .get()!.time
  }

  create(body: Omit<Objective, "id">): Objective {
    const row = this.db.run("INSERT INTO objectives(body) VALUES (?)", [JSON.stringify(body)])
    return { ...body, id: Number(row.lastInsertRowid) }
  }

  private notify(id: number, kind: "blocked" | "integrated" | "satisfied", detail: string) {
    this.db.run(
      `INSERT OR REPLACE INTO inbox
       SELECT session,objective,?,? FROM subscriptions WHERE objective=?`,
      [kind, detail, id],
    )
    this.changed?.()
  }

  save(o: Objective) {
    const update = () => {
      if (o.intervention && this.get(o.id)?.intervention?.ref !== o.intervention.ref)
        this.notify(o.id, "blocked", o.intervention.ref)
      this.update(o)
    }
    if (this.db.inTransaction || !o.intervention) return update()
    this.db.transaction(update)()
  }

  private update({ id, ...body }: Objective) {
    const result = this.db.run("UPDATE objectives SET body = ? WHERE id = ?", [JSON.stringify(body), id])
    if (!result.changes) throw new Error("Objective was closed")
  }

  get(id: number): Objective | undefined {
    const row = this.db
      .query<{ body: string }, [number]>("SELECT body FROM objectives WHERE id = ?")
      .get(id)
    return row ? objective(id, row.body) : undefined
  }

  list(): Objective[] {
    return this.db
      .query<{ id: number; body: string }, []>("SELECT id, body FROM objectives ORDER BY id")
      .all()
      .map((row) => objective(row.id, row.body))
  }

  close(o: Objective, text: string, cleanupCommit?: string) {
    if (o.team) {
      const result = o.phase === "withdrawing" ? { error: "Withdrawn" }
        : o.assessment!.commit ? { commit: o.assessment!.commit } : { unchanged: o.assessment!.base }
      this.db.run("UPDATE teams SET outcome=?, waiter=NULL WHERE id=?", [JSON.stringify(result), o.id])
    }
    if (o.phase === "withdrawing") this.changed?.()
    else this.notify(o.id, o.phase === "landing" ? "integrated" : "satisfied", o.assessment!.account)
    this.db.run("INSERT INTO accounts VALUES (?,?)", [o.id, `${o.name} (${o.repository}): ${text}`])
    if (cleanupCommit)
      this.db.run("INSERT INTO cleanup(name,repository,commit_id) VALUES (?,?,?)", [o.name, o.repository, cleanupCommit])
    for (const waiting of this.list()) {
      if (!waiting.dependsOn.includes(o.id)) continue
      waiting.dependsOn = waiting.dependsOn.filter((id) => id !== o.id)
      if (o.phase === "withdrawing") {
        attention(
          waiting,
          [
            waiting.intervention?.question,
            `Prerequisite ${o.name} was withdrawn. Confirm that work can proceed or revise the contract.`,
          ]
            .filter(Boolean)
            .join("\n"),
        )
      }
      this.save(waiting)
    }
    this.db.run("DELETE FROM objectives WHERE id=?", [o.id])
  }

  hold() {
    return this.db
      .query<{ reference: string; reason: string }, []>("SELECT reference,reason FROM release_hold")
      .get()
  }

  subscribe(session: string, id: number) {
    this.db.run("INSERT OR IGNORE INTO orchestrators(session) VALUES (?)", [session])
    if (this.db.run("INSERT OR IGNORE INTO subscriptions VALUES (?,?)", [session, id]).changes) {
      const b = this.get(id)?.intervention
      if (b) {
        this.db.run("INSERT INTO inbox VALUES (?,?,'blocked',?)", [session, id, b.ref])
        this.changed?.()
      }
    }
  }

  accounts() {
    return this.db
      .query<{ objective: number; text: string }, []>("SELECT * FROM accounts ORDER BY objective")
      .all()
  }
}
