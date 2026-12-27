import { lstatSync } from "node:fs"
import { join } from "node:path"
import type { Integration } from "../hooks"

export async function integrated(root: string, event: Integration) {
  try {
    const config = lstatSync(join(root, "config"), { throwIfNoEntry: false })
    if (!config) return
    if (!config.isDirectory()) throw new Error("Expected a regular config directory")
    const file = join(root, "config/hooks.ts")
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return
    if (!stat.isFile()) throw new Error("Expected a regular hooks.ts file")
    const child = Bun.spawn([process.execPath, import.meta.path, file], {
      cwd: root,
      stdin: Buffer.from(JSON.stringify(event)),
      stdout: "inherit",
      stderr: "ignore",
      timeout: 5 * 60_000,
      killSignal: "SIGKILL",
    })
    if ((await child.exited) === 0) return
  } catch {
    // Keep handler errors and event data out of daemon diagnostics.
  }
  console.error("ERROR: integrated hook failed", { objective: event.objective.id, commit: event.commit })
}

if (import.meta.main) {
  const event: Integration = await Bun.stdin.json()
  const hooks = await import(process.argv[2])
  await hooks.default.integrated(event)
}
