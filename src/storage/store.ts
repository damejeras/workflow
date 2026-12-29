import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import type { Objective } from "../objectives/objective"

function objective(id: number, body: string): Objective {
  return { ...JSON.parse(body), id }
}

export class Store {
  db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    const schema = readFileSync(`${import.meta.dir}/schema.sql`, "utf8")
    const team = readFileSync(`${import.meta.dir}/team.sql`, "utf8")
    const expected = new Database(":memory:")
    try {
      expected.exec(schema)
      const version = (db: Database) =>
        db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version
      const shape = (db: Database) =>
        JSON.stringify(db.query("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name").all())
      expected.exec(team)
      if (version(this.db) !== 0 || version(expected) !== 0)
        throw new Error("Unsupported workflow state version; expected 0")
      const current = shape(expected)
      this.db.transaction(() => {
        const actual = shape(this.db)
        if (actual === "[]") {
          this.db.exec(schema)
          this.db.exec(team)
          return
        }
        if (actual !== current) {
          expected.exec(readFileSync(`${import.meta.dir}/previous.sql`, "utf8"))
          if (actual !== shape(expected)) throw new Error("Incompatible workflow state schema")
          const outstanding = this.db.query<{ id: number }, []>(
            "SELECT id FROM objectives WHERE json_type(body,'$.team') IS NOT 'true' ORDER BY id",
          ).all()
          if (outstanding.length)
            throw new Error(`Unfinished CLI assignments: ${outstanding.map(row => row.id).join(", ")}. ` +
              "Use the previous version to finish or withdraw them, wait for closure, then retry the upgrade.")
          this.db.exec("DROP TABLE inbox; DROP TABLE events; DROP TABLE subscriptions; DROP TABLE orchestrators")
          this.db.exec("UPDATE objectives SET body=json_remove(body,'$.team','$.dependsOn','$.nudges')")
        }
        if (this.db.query(`SELECT 1 FROM objectives LEFT JOIN teams USING(id)
            WHERE teams.id IS NULL OR outcome IS NOT NULL LIMIT 1`).get())
          throw new Error("Missing active team for outstanding assignment")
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

  save({ id, ...body }: Objective) {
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
    const result = o.phase === "withdrawing" ? { error: "Withdrawn" }
      : o.assessment!.commit ? { commit: o.assessment!.commit } : { unchanged: o.assessment!.base }
    this.db.run("UPDATE teams SET outcome=?, waiter=NULL WHERE id=?", [JSON.stringify(result), o.id])
    this.db.run("INSERT INTO accounts VALUES (?,?)", [o.id, `${o.name} (${o.repository}): ${text}`])
    if (cleanupCommit)
      this.db.run("INSERT INTO cleanup(name,repository,commit_id) VALUES (?,?,?)", [o.name, o.repository, cleanupCommit])
    this.db.run("DELETE FROM objectives WHERE id=?", [o.id])
  }

  hold() {
    return this.db
      .query<{ reference: string; reason: string }, []>("SELECT reference,reason FROM release_hold")
      .get()
  }

  accounts() {
    return this.db
      .query<{ objective: number; text: string }, []>("SELECT * FROM accounts ORDER BY objective")
      .all()
  }
}
