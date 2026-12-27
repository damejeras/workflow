import { daemon, lock, stopped } from "./control"

process.umask(0o077)
if (lock("launcher") === undefined) process.exit(0)

let delay = 250
while (!stopped()) {
  const started = performance.now()
  const child = Bun.spawn(daemon, { stdin: "ignore", stdout: "inherit", stderr: "inherit" })
  const code = await child.exited
  if (stopped()) break
  if (performance.now() - started > 60_000) delay = 250
  console.error(`${new Date().toISOString()} daemon exited (${child.signalCode ?? code}); retry in ${delay}ms`)
  const retry = performance.now() + delay
  while (!stopped() && performance.now() < retry) await Bun.sleep(100)
  delay = Math.min(8000, delay * 2)
}
