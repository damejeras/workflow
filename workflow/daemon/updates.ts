import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { directory } from "../settings"
import type { Store } from "../storage/store"
import { installed, running, snapshot } from "./versions"

export class Updates {
  available?: string
  pending?: string
  failed?: string
  private rejected?: string

  constructor(private store: Store, rejected?: string) {
    if (rejected) {
      this.rejected = rejected
      this.failed = "Candidate failed during startup; previous version restored"
    }
  }

  status() {
    return { running, available: this.available, pending: this.pending, failed: this.failed }
  }

  async check() {
    const current = await installed()
    if (!current) return
    this.available = current.version
    if (this.rejected === current.version) return
    this.failed = this.rejected = undefined
    this.pending = current.dirty ? "dirty" : undefined
    if (current.dirty || current.version === running) return

    this.pending = "validating"
    try {
      const path = snapshot(current)
      const temp = mkdtempSync(join(directory, "check-"))
      try {
        const db = join(temp, "workflow.sqlite")
        this.store.db.run("VACUUM INTO ?", [db])
        const proc = Bun.spawn([process.execPath, join(path, "workflow/daemon/supervise.ts"), "validate", db], {
          stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 15_000, killSignal: "SIGKILL",
        })
        const [code, output] = await Promise.all([proc.exited, proc.stdout.text()])
        if (code || output.trim() !== current.version) throw new Error("Candidate startup validation failed")
      } finally {
        rmSync(temp, { recursive: true, force: true })
      }
      this.pending = "draining"
      return current.version
    } catch (error) {
      this.pending = undefined
      this.failed = String(error)
      this.rejected = current.version
      console.error("Workflow update rejected", this.failed)
    }
  }
}
