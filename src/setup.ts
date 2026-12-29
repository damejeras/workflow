import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const jsonc = join(root, "opencode.jsonc")
const json = join(root, "opencode.json")
const file = lstatSync(jsonc, { throwIfNoEntry: false }) ? jsonc : json
const plugin = "./src/opencode"
const current = lstatSync(file, { throwIfNoEntry: false })
if (!current) {
  writeFileSync(file, JSON.stringify({ plugins: [plugin] }, null, 2) + "\n", { flag: "wx" })
} else {
  if (!current.isFile()) throw new Error("Expected a regular workspace opencode.json")
  const source = readFileSync(file, "utf8")
  const config = Bun.JSONC.parse(source)
  const { plugins = [] } = config
  if (!Array.isArray(plugins)) throw new Error("Expected a plugins array in workspace opencode.json")
  if (plugins.includes("./workflow/opencode"))
    throw new Error(`Replace "./workflow/opencode" with "${plugin}" in workspace opencode.json. See config/README.md.`)
  if (!plugins.some(entry => (entry?.package ?? entry) === plugin)) {
    // Preserve comments and unrelated settings. Verify the insertion before writing.
    const updated = config.plugins
      ? source.replace(/"plugins"\s*:\s*\[/, match => match + JSON.stringify(plugin) + (plugins.length ? "," : ""))
      : source.replace("{", '{"plugins":["./src/opencode"]' + (Object.keys(config).length ? "," : ""))
    const result = Bun.JSONC.parse(updated)
    if (!Bun.deepEquals(result, { ...config, plugins: [plugin, ...plugins] }))
      throw new Error("Add ./src/opencode to plugins manually")
    writeFileSync(file, updated)
  }
}
