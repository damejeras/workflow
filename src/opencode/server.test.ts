import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { addTaste } from "./server"

test("workspace taste follows edits without replacing other instructions", async () => {
  const root = mkdtempSync(join(process.env.TMPDIR!, "taste-"))
  const path = join(root, "TASTE.md")
  const source = `Instructions from: ${path}`
  const nested = `Instructions from: ${root}/project/TASTE.md\nOther preferences`
  async function context(...texts: string[]) {
    const system = texts.map(text => ({ type: "text" as const, text }))
    await addTaste(root, system)
    return system.map(part => part.text)
  }

  expect(await context(nested)).toEqual([nested])
  writeFileSync(path, " \n")
  expect(await context(nested)).toEqual([nested])
  writeFileSync(path, "# Preferences\nFirst\n")
  const first = `${source}\n# Preferences\nFirst\n`
  expect(await context(nested)).toEqual([nested, first])

  writeFileSync(path, "# Preferences\nSecond\n")
  const other = `${nested}\n# Preferences\nSecond`
  expect(await context(other)).toEqual([other])
  const grouped = `${nested}\n\n${first}`
  expect(await context(grouped)).toEqual([grouped])
  const backup = `${source}.bak\n# Preferences\nFirst`
  expect(await context(backup)).toEqual([backup, `${source}\n# Preferences\nSecond\n`])
  expect(await context(nested)).toEqual([nested, `${source}\n# Preferences\nSecond\n`])
})
