import { expect, test } from "bun:test"
import { resolve } from "node:path"
import { client, type Session } from "./client"
import { register } from "./server"

const directory = resolve(import.meta.dir, "../..")
const location = { directory }
const id = "ses_0123456789abcdef0123456789"
const message = "msg_0123456789abcdef0123456789"
const time = { updated: 1798376166233 }
const assignment = { id, title: "Test", directory, model: "openai/gpt-6.3-astra#high", role: "worker", objective: 1 } as const
const model = { providerID: "openai", id: "gpt-6.3-astra", variant: "high" }
const metadata = { workflow: { role: "worker", objective: 1, family: "gpt-astra" } }

test("retry adopts only the assigned independent session in the requested location", async () => {
  const available = {
    ...model, enabled: true, status: "active", capabilities: { tools: true },
    family: "gpt-astra", variants: [{ id: "high" }],
  }
  let creates = 0
  const service = client(async (path, body) => {
    if (path === `model?location%5Bdirectory%5D=${encodeURIComponent(directory)}`) {
      return { location, data: [available] }
    }
    expect(path).toBe("session")
    if (!creates++) expect(body).toEqual({ id, title: "Test", location, agent: "build", model, metadata })
    return { data: { id, location, time, agent: "build", model, metadata } }
  })
  await service.ensure(assignment)
  await service.ensure(assignment)
  await expect(service.ensure({ ...assignment, role: "reviewer" })).rejects.toThrow("assignment")
  await expect(service.ensure({ ...assignment, objective: 2 })).rejects.toThrow("assignment")
  available.enabled = false
  await expect(service.ensure(assignment)).rejects.toThrow("unavailable")
  expect(creates).toBe(4)
})

test("queued prompt retains its ID and conflicting admission fails", async () => {
  const service = client(async (path, body) => {
    expect(path).toBe(`session/${id}/prompt`)
    expect(body).toMatchObject({ id: message, resume: false })
    return { data: { id: message, sessionID: id, type: "user", payload: { text: "contract" } } }
  })
  await service.send(id, message, "contract", false)
  await expect(service.send(id, message, "other", false)).rejects.toThrow("mismatch")
  await expect(service.send("../active", message, "contract", false)).rejects.toThrow("session ID")
})

test("interrupt preserves pending input; active, pending and waiting are independent", async () => {
  const service = client(async (path, body) => {
    switch (path) {
      case `session/${id}`: return { data: { id, time, location } }
      case `session/${id}/inbox`: return { data: [{ id: message, type: "user" }] }
      case `session/${id}/permission`: return { data: [] }
      case `session/${id}/form`: return { data: [{ sessionID: id }] }
      case "session/active": return { data: { ses_other: { type: "running" } } }
      case `session/${id}/interrupt?resume=false`:
        expect(body).toEqual({})
        return { interrupted: false }
      default: throw new Error(path)
    }
  })
  await service.interrupt(id)
  expect(await service.status(id)).toEqual({ running: false, waiting: true, pending: true, updated: time.updated })
})

test("root guidance survives empty and offline lookups; only participating roots get status", async () => {
  let session: Session = { id, location, time }
  const service = client(async () => ({ data: session }))
  let lookups = 0
  const run = async () => {
    const system: { type: "text"; text: string }[] = []
    await register({
      location,
      session: {
        get: async () => session,
        hook: async (name, callback) => {
          expect(name).toBe("context")
          await callback({ sessionID: session.id, system })
        },
      },
    }, async key => {
      lookups++
      if (key === "ses_error") throw new Error("offline")
      return key === id ? "notice" : ""
    })
    return system
  }
  expect(await service.root(id, directory)).toBe(true)
  const guidance = { type: "text", text: expect.stringContaining("# Orchestration") }
  expect(await run()).toEqual([guidance, { type: "text", text: "notice" }])
  for (const change of [{ time: { ...time, archived: 1 } }, { parentID: "ses_parent" }, { metadata }, { location: { directory: "/" } }]) {
    session = { id, location, time, ...change }
    expect(await service.root(id, directory)).toBe(false)
    expect(await run()).toEqual([])
  }
  expect(lookups).toBe(1)
  session = { id: "ses_fork", fork: { sessionID: id }, location, time }
  expect(await run()).toEqual([guidance])
  session = { id: "ses_error", location, time }
  expect(await run()).toEqual([guidance])
})
