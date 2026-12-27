import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { digest } from "./objectives/evaluate"
import type { Config } from "./request"

const runtime = realpathSync(join(import.meta.dir, ".."))
const workspace = join(runtime, ".workflow-root")
export const root = existsSync(workspace) ? readFileSync(workspace, "utf8") : runtime
export const directory = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
  "workflow",
  digest(root).slice(0, 20),
)
export const socket = join(directory, "daemon.sock")
export const caller = process.env.OPENCODE_SESSION_ID ?? ""

export function settings(): Config {
  const local = join(root, ".workflow/local.json")
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"))
  const config: Config = {
    ...read(join(import.meta.dir, "config.json")),
    ...(existsSync(local) && read(local)),
  }
  if (!Number.isFinite(config.jevThreshold) || config.jevThreshold < 0 || config.jevThreshold > 1)
    throw new Error("jevThreshold must be a probability in [0,1]")
  for (const model of [config.worker, config.reviewer, config.evaluator]) {
    if (
      !/^[\w.-]+\/[\w.-]+(#[\w.-]+)?$/.test(model) ||
      (model === config.evaluator && model.includes("#"))
    )
      throw new Error("Expected provider/model IDs")
  }
  const family = (model: string) => {
    const name = model.toLowerCase().split("/")[1]
    if (/claude|sonnet|opus|haiku/.test(name)) return "claude"
    if (/^gpt|codex|^o\d/.test(name)) return "openai"
    if (/gemini/.test(name)) return "gemini"
    throw new Error(`Unknown model family: ${model}. Register it in workflow/settings.ts first.`)
  }
  if (family(config.worker) === family(config.reviewer)) throw new Error("Use different model families")
  if (
    !Array.isArray(config.check) ||
    !config.check.length ||
    config.check.some((x) => typeof x !== "string" || !x)
  )
    throw new Error(
      'Set the required verification command as "check": ["program","argument"] in .workflow/local.json',
    )
  for (const n of [config.pollSeconds, config.idleSeconds])
    if (!Number.isInteger(n) || n < 1 || n > 86400) throw new Error("Invalid interval (seconds)")
  return config
}

export function prepareDirectory() {
  if (Buffer.byteLength(socket) >= 104)
    throw new Error("Choose a shorter XDG_STATE_HOME for the Unix socket")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
}
