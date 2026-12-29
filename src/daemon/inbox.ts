import type { Store } from "../storage/store"

type Notice = {
  objective: number
  kind: "blocked" | "integrated" | "satisfied"
  detail: string
}

function take(store: Store, session: string) {
  const { db } = store
  return db.transaction(() => {
    const rows = db.query<Notice, [string]>(
      "DELETE FROM inbox WHERE session=? RETURNING objective,kind,detail",
    ).all(session)
    const updates = []
    for (const { objective, kind, detail } of rows) {
      if (kind !== "blocked") {
        updates.push({ objective, kind, summary: detail })
        continue
      }
      const o = store.get(objective)
      const b = o?.intervention
      if (o && b && b.ref === detail)
        updates.push({ objective, kind, title: o.title, ref: b.ref, question: b.question, recommendation: b.recommendation })
    }
    if (updates.length || !db.query("SELECT 1 FROM subscriptions WHERE session=? LIMIT 1").get(session))
      return { updates }
  })()
}

export type Batch = NonNullable<ReturnType<typeof take>>

export class Inbox {
  private waiting = new Map<string, () => void>()
  private draining = false

  constructor(private store: Store, private paused: () => boolean) {
    // Store writes are synchronous. Recheck after the transaction commits,
    // independently of long-running peer operations and integration hooks.
    store.changed = () => {
      if (this.waiting.size) queueMicrotask(() => {
        for (const check of this.waiting.values()) check()
      })
    }
  }

  stop() {
    this.draining = true
    for (const check of this.waiting.values()) check()
  }

  receive(session: string, verify: () => Promise<void>, signal?: AbortSignal) {
    if (this.waiting.has(session)) throw new Error("Receive already pending in this session")
    return new Promise<Batch>((resolve, reject) => {
      let verified = false
      const finish = () => {
        this.waiting.delete(session)
        signal?.removeEventListener("abort", check)
      }
      const check = () => {
        if (this.waiting.get(session) !== check) return
        try {
          if (this.draining || this.paused() || signal?.aborted)
            throw new Error("Receive interrupted")
          if (!verified) return
          const batch = take(this.store, session)
          if (!batch) return
          resolve(batch)
        } catch (error) {
          reject(error)
        }
        finish()
      }
      this.waiting.set(session, check)
      signal?.addEventListener("abort", check)
      // Reserve before the asynchronous eligibility lookup so overlapping
      // callers cannot both see an initially empty wait slot.
      verify().then(() => {
        verified = true
        check()
      }, error => {
        if (this.waiting.get(session) !== check) return
        finish()
        reject(error)
      })
    })
  }
}
