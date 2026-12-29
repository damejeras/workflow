import { isAbsolute } from "node:path"

type Assignment = {
  id: string
  title: string
  directory: string
  model: string
  role: "worker" | "reviewer"
  objective: number
}

type Model = { providerID: string; id: string; variant?: string }
type Available = Model & {
  enabled: boolean
  status: string
  family?: string
  variants: { id: string }[]
  capabilities: { tools: boolean }
}

export type Session = {
  id: string
  parentID?: string
  fork?: unknown
  location: { directory: string }
  time: { updated: number; archived?: number }
  agent?: string
  model?: Model
  metadata?: { workflow?: { objective: number; role: string; family?: string } }
}

const sessionID = /^ses_[A-Za-z0-9_-]+$/

function sessionPath(id: string) {
  if (!sessionID.test(id)) throw new Error("Invalid OpenCode session ID")
  return `session/${id}`
}

export function eligibleRoot(session: Session, id: string, directory: string) {
  return sessionID.test(id) && session.id === id &&
    isAbsolute(directory) && session.location.directory === directory &&
    session.parentID === undefined && session.time.archived === undefined &&
    session.metadata?.workflow === undefined
}

export class OpenCodeUnavailable extends Error {}

async function api(path: string, body?: object): Promise<unknown> {
  const args = ["opencode", "api", body ? "post" : "get", `/api/${path}`]
  if (body && Object.keys(body).length) args.push("--data", JSON.stringify(body))
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "ignore", timeout: 15_000 })
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()])
  if (code !== 0) throw new OpenCodeUnavailable(`OpenCode ${args[2]} ${path} failed (exit ${code})`)
  try {
    return JSON.parse(output)
  } catch {
    throw new Error(`Invalid OpenCode response for ${path}`)
  }
}

export function client(request = api) {
  async function data<T>(path: string, body?: object): Promise<T> {
    const response = await request(path, body) as { data: T }
    if (response?.data == null) throw new Error(`Missing OpenCode data for ${path}`)
    return response.data
  }

  async function pending(path: string) {
    const items = await data<unknown[]>(path)
    if (!Array.isArray(items)) throw new Error(`Expected OpenCode list for ${path}`)
    return items.length > 0
  }

  return {
    async ensure({ id, title, directory, model, role, objective }: Assignment) {
      sessionPath(id)
      if (!isAbsolute(directory) || !Number.isSafeInteger(objective) || objective < 1 ||
          (role !== "worker" && role !== "reviewer")) throw new Error("Invalid OpenCode assignment")

      const [name, variant, ...extra] = model.split("#")
      const query = new URLSearchParams({ "location[directory]": directory })
      const catalog = await request(`model?${query}`) as {
        location: { directory: string }
        data: Available[]
      }
      const selected = catalog.data.find(m => `${m.providerID}/${m.id}` === name)
      if (catalog.location.directory !== directory || !selected?.enabled ||
          selected.status === "deprecated" || !selected.capabilities.tools || extra.length ||
          (variant !== undefined && variant !== "default" && !selected.variants.some(v => v.id === variant))) {
        throw new Error(`OpenCode model unavailable for tool use: ${model}`)
      }

      const ref = { providerID: selected.providerID, id: selected.id, variant }
      const workflow = { role, objective, family: selected.family }
      // V2 returns the original session unchanged when the caller retries this ID.
      const session = await data<Session>("session", {
        id, title, location: { directory }, agent: "build", model: ref, metadata: { workflow },
      })
      const assignment = session.metadata?.workflow
      if (session.id !== id || session.parentID !== undefined || session.fork !== undefined ||
          session.time.archived !== undefined || session.location.directory !== directory ||
          session.agent !== "build" || session.model?.providerID !== ref.providerID ||
          session.model.id !== ref.id || (session.model.variant ?? "default") !== (variant ?? "default") ||
          assignment?.objective !== objective || assignment.role !== role || assignment.family !== selected.family) {
        throw new Error(`OpenCode session ${id} does not match the assignment`)
      }
    },

    async send(session: string, messageID: string, text: string, resume: boolean, delivery?: "queue") {
      if (!/^msg_[A-Za-z0-9_-]+$/.test(messageID)) throw new Error("Invalid OpenCode message ID")
      const item = await data<{ type: string; sessionID: string; id: string; payload: { text: string } }>(
        `${sessionPath(session)}/prompt`, { id: messageID, text, resume, delivery },
      )
      if (item.type !== "user" || item.sessionID !== session || item.id !== messageID || item.payload.text !== text) {
        throw new Error(`OpenCode prompt receipt mismatch for ${messageID}`)
      }
    },

    async retire(id: string, directory: string, objective: number) {
      const path = sessionPath(id)
      const info = await data<Session>(path)
      if (info.id !== id || info.location.directory !== directory ||
          info.metadata?.workflow?.objective !== objective || info.parentID || info.fork)
        throw new Error(`Preserving unexpected session ${id}`)
      if (await pending(`${path}/message`) || await pending(`${path}/inbox`) ||
          Object.hasOwn(await data<object>("session/active"), id))
        throw new Error(`Preserving activity in ${id}`)
      if (info.time.archived !== undefined) return
      // Archive instead of deleting history: a prompt might arrive during the request.
      const proc = Bun.spawn(["opencode", "api", "patch", `/api/${path}`, "--data", '{"archived":true}'],
        { stdout: "ignore", stderr: "ignore", timeout: 15_000 })
      if (await proc.exited) throw new Error(`Could not archive ${id}`)
    },

    async inspect(id: string, directory: string) {
      const path = sessionPath(id)
      const info = await data<Session>(path)
      const messages = await data<{ id: string; sessionID?: string }[]>(`${path}/message`)
      if (info.id !== id || info.location.directory !== directory || !Array.isArray(messages) ||
          messages.some(m => !m.id.startsWith("msg_") || (m.sessionID && m.sessionID !== id))) throw new Error("Unresolvable assignment session")
    },

    async status(session: string) {
      const path = sessionPath(session)
      const [info, inbox, permission, form, active] = await Promise.all([
        data<Session>(path), pending(`${path}/inbox`), pending(`${path}/permission`),
        pending(`${path}/form`), data<Record<string, { type: "running" }>>("session/active"),
      ])
      if (info.id !== session || !Number.isSafeInteger(info.time.updated) ||
          typeof active !== "object" || Array.isArray(active)) throw new Error("Invalid OpenCode status")
      return {
        running: Object.hasOwn(active, session),
        pending: inbox,
        waiting: permission || form,
        updated: info.time.updated,
      }
    },

    async interrupt(session: string) {
      const result = await request(`${sessionPath(session)}/interrupt?resume=false`, {}) as { interrupted: boolean }
      if (typeof result?.interrupted !== "boolean") throw new Error("Invalid OpenCode interrupt response")
    },

    async root(session: string, directory: string) {
      return eligibleRoot(await data<Session>(sessionPath(session)), session, directory)
    },
  }
}

export const openCode = client()
