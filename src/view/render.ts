import {
  closeSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, unlinkSync, writeFileSync, constants,
} from "node:fs"
import { dirname, join } from "node:path"
import { randomUUID } from "node:crypto"

const states = ["queued", "active", "blocked"] as const

export type ObjectiveView = {
  id: number
  name: string
  repository: string
  title: string
  contract: string
  state: typeof states[number]
  progress: string
  question?: string
  recommendation?: string
  handler?: string
  heldSince?: string
}

function marker(name: string) {
  return `<!-- Generated objective: ${name}. Local edits will be replaced. -->\n`
}

function markdown(o: ObjectiveView) {
  const assignment = `**Checkout:** \`${join(dirname(o.repository), o.name)}\` · **Branch:** \`objective/${o.name}\``
  const sections = [`# ${o.title}`, `**Primary:** \`${o.repository}\``]

  switch (o.state) {
    case "queued":
      sections.push(`**Waiting for:** ${o.progress}`)
      break
    case "active":
      sections.push(`**Last confirmed:** ${o.progress}  \n${assignment}`)
      break
    case "blocked": {
      if (o.question) sections.push(`> **Decision needed:** ${o.question.replaceAll("\n", "\n> ")}`)
      const since = o.heldSince ? ` · since ${o.heldSince}` : ""
      const handling = o.handler ? `${o.handler}${since}` : "Unassigned"
      const recommendation = o.recommendation ? `  \n**Recommendation:** ${o.recommendation}` : ""
      sections.push(`**Handling:** ${handling}${recommendation}`, o.progress)
      break
    }
  }

  sections.push(o.contract)
  if (o.state === "blocked") sections.push("## Assignment", assignment)
  return marker(o.name) + sections.join("\n\n") + "\n"
}

function directory(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) mkdirSync(path)
  else if (!entry.isDirectory()) throw new Error(`Expected a directory at ${path}`)
}

function generated(path: string, name: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) return
  if (!entry.isFile()) return null
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const text = readFileSync(fd, "utf8")
    return text.startsWith(marker(name)) ? { text, mode: entry.mode & 0o777 } : null
  } finally {
    closeSync(fd)
  }
}

function publish(path: string, o: ObjectiveView) {
  const previous = generated(path, o.name)
  if (previous === null) throw new Error(`Refusing to overwrite ${path}`)
  const text = markdown(o)
  if (previous?.text === text && previous.mode === 0o444) return

  const temp = join(dirname(path), `.objective-${randomUUID()}.tmp`)
  const fd = openSync(temp, "wx", 0o600)
  try {
    try {
      writeFileSync(fd, text)
      fchmodSync(fd, 0o444)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

const objectiveName = /^\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*$/

// Each call receives the complete live snapshot, including on startup.
export function render(root: string, objectives: ObjectiveView[]): void {
  const tree = join(root, "objectives")
  directory(root)
  directory(tree)
  for (const state of states) directory(join(tree, state))

  const live = new Set<string>()
  for (const o of objectives) {
    if (!states.includes(o.state) || !objectiveName.test(o.name)) {
      throw new Error(`Invalid objective path: ${o.state}/${o.name}`)
    }
    const path = join(tree, o.state, `${o.name}.md`)
    publish(path, o)
    live.add(path)
  }

  // Publish first so a failed move never removes the last readable copy.
  for (const state of states) {
    const folder = join(tree, state)
    for (const file of readdirSync(folder)) {
      if (!file.endsWith(".md")) continue
      const name = file.slice(0, -3)
      const path = join(folder, file)
      if (!live.has(path) && objectiveName.test(name) && generated(path, name)) {
        unlinkSync(path)
      }
    }
  }
}