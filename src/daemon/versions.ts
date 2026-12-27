import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { digest } from "../objectives/evaluate"
import { directory, root } from "../settings"
import { execute } from "../delivery/git"

export const active = join(directory, "current")
export const runtime = join(import.meta.dir, "../..")
export const running = runtime === root ? "local" : basename(runtime)
const paths = ["bin/wf", "src"]

// The previous layout pinned a launcher that cannot discover src/ updates.
export function pinned() {
  return existsSync(join(active, "src/daemon/supervise.ts"))
}

export async function installed() {
  if (!existsSync(join(root, ".git"))) return
  const tree = await execute("ignore", root, "ls-tree", "-rz", "HEAD", "--", ...paths)
  const entries = tree.split("\0").filter(line =>
    line && !line.endsWith(".test.ts") && !line.includes("\tsrc/tests/"))
  const version = digest(entries.join("\0"))
  const dirty = await execute("ignore", root, "status", "--porcelain=v1", "--no-renames", "-z", "-uall",
    "--", ...paths, ":(exclude)src/tests", ":(exclude,glob)**/*.test.ts")
  return { version, entries, dirty: !!dirty }
}

type Installed = NonNullable<Awaited<ReturnType<typeof installed>>>

// Copy only bytes matching the committed manifest, even across a concurrent checkout.
export function snapshot({ version, entries, dirty }: Installed) {
  if (dirty) throw new Error("Clean workspace runtime edits before first startup")
  const destination = join(directory, version)
  if (existsSync(destination)) return destination
  const temp = mkdtempSync(join(directory, "runtime-"))
  try {
    for (const entry of entries) {
      const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/s.exec(entry)
      if (!match) throw new Error("Expected regular workflow files")
      const [, mode, id, path] = match
      const bytes = readFileSync(join(root, path))
      const hash = new Bun.CryptoHasher(id.length === 40 ? "sha1" : "sha256")
      if (hash.update(`blob ${bytes.length}\0`).update(bytes).digest("hex") !== id)
        throw new Error("Workflow checkout does not match committed bytes")
      const file = join(temp, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes, { mode: mode === "100755" ? 0o700 : 0o600 })
    }
    writeFileSync(join(temp, ".workflow-root"), root)
    renameSync(temp, destination)
    return destination
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
