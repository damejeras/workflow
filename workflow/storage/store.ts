import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { attention, type Objective } from "../objectives/objective"

export class Store {
  db: Database

  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true })
    this.db.exec(readFileSync(`${import.meta.dir}/schema.sql`, "utf8"))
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
    return row ? { ...JSON.parse(row.body), id } : undefined
  }

  list(): Objective[] {
    return this.db
      .query<{ id: number; body: string }, []>("SELECT id, body FROM objectives ORDER BY id")
      .all()
      .map((row) => ({ ...JSON.parse(row.body), id: row.id }))
  }

  close(o: Objective, text: string, cleanupCommit?: string) {
    this.db.run("INSERT INTO accounts VALUES (?,?)", [o.id, `${o.name}: ${text}`])
    if (cleanupCommit)
      this.db.run("INSERT INTO cleanup(name,commit_id) VALUES (?,?)", [o.name, cleanupCommit])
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

  registered(session: string) {
    return !!this.db.query("SELECT 1 FROM orchestrators WHERE session=?").get(session)
  }

  subscribe(session: string, id: number) {
    this.db.run("INSERT OR IGNORE INTO subscriptions VALUES (?,?)", [session, id])
  }

  accounts() {
    return this.db
      .query<{ objective: number; text: string }, []>("SELECT * FROM accounts ORDER BY objective")
      .all()
  }
}
