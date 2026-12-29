import { wait } from "./wait"

type Input = { repository: string; objective: string; force?: boolean }
type Call = { id: string; sessionID: string; messageID: string; signal: AbortSignal; codemode?: boolean; automation?: unknown }
type Notice = { sessionID: string; text: string; observed: boolean }
export type Messages = { metadata?: { workflowNotice?: string }; content: unknown }[]
export type Synthetic = (args: {
  sessionID: string; text: string; metadata: { workflowNotice: string }; id: string; description: string
}) => Promise<unknown>

const string = { type: "string", minLength: 1 }
function shape(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: "object", properties, required, additionalProperties: false }
}

export function delegation(synthetic: Synthetic) {
  const active = new Map<string, { payload: string; promise: ReturnType<typeof wait> }>()
  const pending = new Map<string, Notice>()
  function context(sessionID: string, messages: Messages) {
    for (const m of messages) {
      const entry = pending.get(m.metadata?.workflowNotice ?? "")
      if (!entry || entry.sessionID !== sessionID) continue
      const parts = Array.isArray(m.content) ? m.content : [m.content]
      if (parts.some(p => (typeof p === "string" ? p : p?.text)?.includes(entry.text))) entry.observed = true
    }
  }
  const tool = {
    name: "delegate",
    options: { namespace: "team", codemode: { idempotent: true } },
    description: "With explicit owner authorization delegate a complete Markdown objective with a heading to an independent pair. Exact repository folder. Use // @options: {\"background\": true}. Wait for local integration or unchanged SHA; force overrides quality concerns only.",
    input: shape({ repository: string, objective: string, force: { type: "boolean" } }, ["repository", "objective"]),
    output: { anyOf: [shape({ commit: string }), shape({ unchanged: string }), shape({ concerns: { type: "array", items: string } })] },
    async execute(input: Input, call: Call) {
      if (!call.codemode || call.automation) throw new Error("Use a workspace Code Mode background script")
      const { sessionID, signal } = call
      const { repository, objective, force } = input
      if (typeof repository !== "string" || typeof objective !== "string" ||
          (force !== undefined && typeof force !== "boolean")) throw new Error("Invalid delegation input")
      const invocation = JSON.stringify([call.messageID, call.id])
      const key = JSON.stringify([sessionID, invocation])
      const payload = JSON.stringify([repository, objective, force])
      const prior = active.get(key)
      if (prior) {
        if (prior.payload !== payload) throw new Error("Invocation reused with different input")
        return { output: await prior.promise }
      }
      let marker: string | undefined
      try {
        const promise = wait({
          action: "team", session: sessionID, target: repository,
          args: { contract: objective, force: String(force), invocation },
        }, signal, async (id, text) => {
          if (!marker) {
            marker = id
            pending.set(id, { sessionID, text, observed: false })
            await Promise.race([
              synthetic({ sessionID, id, text, description: text, metadata: { workflowNotice: id } }),
              new Promise((_, reject) => {
                const stop = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
                stop.addEventListener("abort", () => reject(new Error("Notice interrupted or expired")), { once: true })
              }),
            ])
          }
          return pending.get(id)?.observed === true
        })
        active.set(key, { payload, promise })
        return { output: await promise }
      } finally {
        active.delete(key)
        if (marker) pending.delete(marker)
      }
    },
  }
  return { tool, context }
}
