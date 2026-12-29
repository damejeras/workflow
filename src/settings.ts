import { existsSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import defaults from "./config.json"

export const root = realpathSync(join(import.meta.dir, ".."))

export function settings(workspace = root) {
  const local = join(workspace, "config/workflow.json")
  const config: typeof defaults = {
    ...defaults,
    ...(existsSync(local) && JSON.parse(readFileSync(local, "utf8"))),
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
    const name = model.toLowerCase().split("/")[1].split("#")[0]
    if (/claude|sonnet|opus|haiku/.test(name)) return "claude"
    if (/^gpt|codex|^o\d/.test(name)) return "openai"
    if (/gemini/.test(name)) return "gemini"
    throw new Error(`Unknown model family: ${model}. Register it in src/settings.ts first.`)
  }
  if (family(config.worker) === family(config.reviewer)) throw new Error("Use different model families")
  return config
}
