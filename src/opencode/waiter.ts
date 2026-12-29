import { closeSync, openSync, readlinkSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { directory, prepareDirectory } from "../settings"

// Linux closes the descriptor even on SIGKILL. A random unlinked name fences
// reuse of both PID and descriptor, and survives daemon handover without a TTL.
export function waiter(signal: AbortSignal, path = directory) {
  if (path === directory) prepareDirectory()
  signal.throwIfAborted()
  const nonce = crypto.randomUUID()
  const file = join(path, nonce)
  const fd = openSync(file, "wx", 0o600)
  unlinkSync(file)
  let open = true
  function close() {
    signal.removeEventListener("abort", close)
    if (open) closeSync(fd)
    open = false
  }
  signal.addEventListener("abort", close, { once: true })
  return { key: `${process.pid}:${fd}:${nonce}`, close }
}

export function alive(key: string | null) {
  if (!key || !/^\d+:\d+:[a-f0-9-]{36}$/.test(key)) return false
  const [pid, fd, nonce] = key.split(":")
  try {
    return readlinkSync(`/proc/${pid}/fd/${fd}`).endsWith(`/${nonce} (deleted)`)
  } catch {
    return false
  }
}
