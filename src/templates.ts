import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })

export function copyTemplates(templates: string, target: string) {
  if (!stat(templates)?.isDirectory() || realpathSync(templates) !== templates) return

  function copy(directory: string) {
    for (const name of readdirSync(join(templates, directory))) {
      const path = join(directory, name)
      if (path === "README.md") continue
      const source = join(templates, path)
      const from = lstatSync(source)
      const destination = join(target, path)
      const to = stat(destination)
      if (name.toLowerCase() === ".git" || from.isSymbolicLink() || to?.isSymbolicLink()) continue
      if (from.isDirectory()) {
        if (!to) mkdirSync(destination)
        if (!to || to.isDirectory()) copy(path)
      } else if (from.isFile() && (!to || to.isFile())) {
        const bytes = readFileSync(source)
        // Replace the directory entry; a project hook may have made a hard link.
        if (to) unlinkSync(destination)
        writeFileSync(destination, bytes, { flag: "wx", mode: from.mode & 0o777 })
      }
    }
  }
  copy("")
}
