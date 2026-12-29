import { existsSync } from "node:fs"
import { directory, root, socket } from "../settings"
import type { Command } from "../request"
import { waiter } from "./waiter"

type Update = {
  concerns?: string[]
  id?: number
  notice?: string
  text?: string
  result?: { commit: string } | { unchanged: string }
}

// The plugin runs inside OpenCode, where process.execPath isn't the Bun CLI.
// Let the installed launcher select the runtime, including during handover.
async function contact() {
  const proc = Bun.spawn([`${root}/bin/wf`, "status"], {
    cwd: root, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 25_000,
  })
  const error = await proc.stderr.text()
  if (await proc.exited) throw new Error(error || "Cannot contact workflow daemon")
}

async function request(command: Command, signal: AbortSignal): Promise<Update> {
  const body = JSON.stringify(command)
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    if (existsSync(`${directory}/stopped`)) throw new Error("Workflow stopped")
    let response
    try {
      response = await fetch("http://localhost/", {
        unix: socket, method: "POST", body, timeout: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
      })
      if (response.status !== 503) {
        const { result, error } = await response.json()
        if (!response.ok) return Promise.reject(new Error(error ?? "Workflow operation failed"))
        return result
      }
    } catch (error) {
      if (attempt >= 3 || signal.aborted) throw error
    }
    if (attempt >= 3) throw new Error("Workflow unavailable during handover")
    await contact()
  }
}

export async function wait(command: Command, signal: AbortSignal,
  observe?: (notice: string, text: string) => Promise<boolean>) {
  const handle = waiter(signal)
  let id: number | undefined
  try {
    await contact()
    const { session, args } = command
    const admission = await request({ ...command, args: { ...args, waiter: handle.key } }, signal)
    if (admission.concerns) return { concerns: admission.concerns }
    id = admission.id
    if (!id) throw new Error("Missing team ID")
    if (admission.result) {
      if ("error" in admission.result) throw new Error(String(admission.result.error))
      return admission.result
    }
    const watch = { waiter: handle.key, invocation: args.invocation, observed: "" }
    for (;;) {
      const update = await request({ session, action: "watch", target: String(id), args: watch }, signal)
      if (update.result) return update.result
      if (update.notice && observe && await observe(update.notice, update.text!)) watch.observed = update.notice
      await Bun.sleep(update.notice ? 200 : 1000)
    }
  } catch (error) {
    throw new Error(`${id ? `Team #${id}: ` : ""}${signal.aborted ? "cancelled" : (error as Error).message}`)
  } finally {
    handle.close()
  }
}
