import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const stat = (name: string) => lstatSync(join(root, name), { throwIfNoEntry: false })
for (const [old, target] of [["hooks.ts", "config/hooks.ts"], [".workflow/local.json", "config/workflow.json"]]) {
  if (stat(old) && !stat(target))
    console.warn(`Setup: ${old} is ignored. To keep using it, migrate to ${target}. See config/README.md.`)
}

const file = join(root, "opencode.json")
const plugin = "./src/opencode"
const current = lstatSync(file, { throwIfNoEntry: false })
if (!current) {
  writeFileSync(file, JSON.stringify({ plugins: [plugin] }, null, 2) + "\n", { flag: "wx" })
} else {
  if (!current.isFile()) throw new Error("Expected a regular workspace opencode.json")
  const { plugins = [] } = Bun.JSONC.parse(readFileSync(file, "utf8"))
  if (!Array.isArray(plugins)) throw new Error("Expected a plugins array in workspace opencode.json")
  if (plugins.includes("./workflow/opencode"))
    throw new Error(`Replace "./workflow/opencode" with "${plugin}" in workspace opencode.json. See config/README.md.`)
}
