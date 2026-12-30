import { afterAll } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"

// Run before project.ts snapshots the Git environment.
const tmp = mkdtempSync(join(import.meta.dir, "../../.test-"))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key]
}
Object.assign(process.env, {
  HOME: tmp, TMPDIR: tmp, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.org",
  GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.org",
})
