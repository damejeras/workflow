import { digest } from "../objectives/evaluate"

export type Model = { providerID: string; id: string; variant?: string }
export type Team = {
  team: string; worker: string; reviewer: string; branch: string; worktree: string
}
export type Assignment = Team & {
  workspace: string; repository: string; origin: string; role: "worker" | "reviewer"
  workerModel: string; reviewerModel: string; base: string; identity: string; objectiveHash: string
}
export type Session = {
  id: string; parentID?: string; fork?: unknown; time: { archived?: number }
  revert?: unknown; permissions?: unknown[]; agent?: string; model?: Model; location: { directory: string }
  metadata?: { workflow?: unknown; team?: Assignment }
}
export type Message = {
  id: string; type: string; text?: string; metadata?: Record<string, unknown>
  location?: { directory: string }; previous?: { location: { directory: string } }; model?: Model; agent?: string
  payload?: { text?: string; metadata?: Record<string, unknown> }; finish?: string; outcome?: string; retry?: unknown
  time?: { created?: number; completed?: number }; error?: unknown; content?: {
    type: string; text?: string; name?: string
    state?: { status: string; input?: Record<string, unknown>; content?: { text?: string }[] }
  }[]
}
type Page<T> = { data: T[]; cursor: { next?: string | null } }
type Notice = {
  sessionID: string; id: string; text: string; description: string
  metadata: Record<string, string>; delivery?: "queue"; resume?: boolean
}
export type Sessions = {
  get(input: { sessionID: string }): Promise<Session>
  create(input: { id: string; agent: string; title: string; parentID: string; permissions: unknown[]
    model: Model; metadata: { team: Assignment } }): Promise<Session>
  wait(input: { sessionID: string }): Promise<unknown>
  move(input: { sessionID: string; directory: string }): Promise<unknown>
  prompt(input: { sessionID: string; id: string; text: string; delivery: "queue" }): Promise<Message & { sessionID: string }>
  synthetic(input: Notice): Promise<unknown>
  list(input: { order?: "asc"; limit: number; cursor?: string }): Promise<Page<Session>>
}

export function eligible(s: Session, id: string, root: string) {
  return s.id === id && /^ses_[\w-]+$/.test(id) && s.location.directory === root &&
    !s.revert && !s.parentID && !s.fork && s.time.archived == null && !s.metadata?.workflow && !s.metadata?.team
}

export function teamKey(workspace: string, origin: string, repository: string, objectiveHash: string) {
  return digest(JSON.stringify([workspace, origin, repository, objectiveHash]))
}

export function members(team: string) {
  return { worker: "ses_w" + team, reviewer: "ses_r" + team }
}

export async function pages<T>(read: (cursor?: string) => Promise<Page<T>>) {
  const result: T[] = []
  const seen = new Set<string>()
  let cursor: string | null | undefined
  do {
    const page: Page<T> = await read(cursor ?? undefined)
    result.push(...page.data)
    cursor = !page.data.length ? undefined : page.cursor.next
    if (cursor && seen.has(cursor)) throw new Error("Repeated OpenCode cursor")
    if (cursor) seen.add(cursor)
  } while (cursor)
  return result
}

// The 2.6.7 plugin session domain lacks transcript and inbox reads.
async function get(id: string, path: string) {
  if (!/^ses_[\w-]+$/.test(id)) throw new Error("Invalid session ID")
  return request("session/" + id + "/" + path)
}

export async function request(path: string) {
  const proc = Bun.spawn(["opencode", "api", "get", "/api/" + path],
    { stdout: "pipe", stderr: "ignore", timeout: 15000 })
  const raw = await new Response(proc.stdout).text()
  if (await proc.exited) throw new Error("OpenCode read failed: " + path)
  return JSON.parse(raw)
}

export const history = (id: string) => pages<Message>(cursor =>
  get(id, "message?limit=100&" + (cursor ? "cursor=" + encodeURIComponent(cursor) : "order=asc")))
export const pending = async (id: string, path = "inbox"): Promise<Message[]> => (await get(id, path)).data

export function authorize(messages: Message[], messageID: string, inbox: Message[]) {
  const index = messages.findIndex(m => m.id === messageID && m.type === "assistant")
  if (index < 0 || inbox.length) throw new Error("Cannot establish a direct owner turn")
  // The session's selected agent can change while a background call is queued.
  if (messages[index].agent !== "orchestrator") throw new Error("Only the orchestrator can delegate")
  const start = messages.slice(0, index).findLastIndex(m => m.type === "idle") + 1
  // A background script may run after idle. Never move the authority
  // boundary forward to a more recent user prompt or past a queued notice.
  const turn = messages.slice(start).filter(m => m.type !== "idle")
  const users = messages.slice(start, index).filter(m => m.type === "user")
  if (users.length !== 1 || turn.filter(m => m.type === "user").length !== 1 ||
      users.some(m => !m.text?.trim() || Object.keys(m.metadata ?? {}).length) ||
      turn.some(m => m.type !== "assistant" && m.type !== "user"))
    throw new Error("Delegate only from an unmixed owner turn")
}
