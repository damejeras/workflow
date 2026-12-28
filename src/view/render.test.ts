import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { render, type ObjectiveView } from "./render"

const order: ObjectiveView = {
  id: 11,
  repository: "/ws/repositories/shop/main",
  name: "011-order-idempotency",
  title: "Order retries",
  contract: "## Desired outcome\n\nA retry creates **one** charge.",
  state: "queued",
  progress: "Assignment.",
}

let root: string
let tree: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "objective-view-"))
  tree = join(root, "objectives")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function file(state: ObjectiveView["state"]) {
  return join(tree, state, `${order.name}.md`)
}

test("a decision stays visible through handoff and disappears on resumption", () => {
  render(root, [order])
  expect(readFileSync(file("queued"), "utf8")).toContain("**Waiting for:** Assignment.")
  const blocked: ObjectiveView = {
    ...order, state: "blocked", question: "Can a token expire?",
    recommendation: "Keep it for a day.", progress: "Retries have no time limit.",
  }
  render(root, [blocked])
  expect(existsSync(file("queued"))).toBe(false)
  expect(readFileSync(file("blocked"), "utf8")).toContain("Unassigned")

  render(root, [{ ...blocked, handler: "ses_owner", heldSince: "10:15 UTC" }])
  const text = readFileSync(file("blocked"), "utf8")
  for (const fact of [
    "# Order retries", "Can a token expire?", "ses_owner", "10:15 UTC",
    "Keep it for a day.", blocked.progress, order.contract,
    "/ws/repositories/shop/011-order-idempotency", "objective/011-order-idempotency",
  ]) expect(text).toContain(fact)

  render(root, [{ ...order, state: "active", progress: "Tests passed." }])
  expect(existsSync(file("blocked"))).toBe(false)
  const active = readFileSync(file("active"), "utf8")
  expect(active).toContain("**Last confirmed:** Tests passed.")
  expect(active).not.toContain("Decision needed")
  render(root, [])
  expect(readdirSync(join(tree, "active"))).toEqual([])
})

test("rebuild restores missing files, replaces changes and leaves unchanged readers alone", () => {
  render(root, [order])
  const path = file("queued")
  const original = statSync(path)
  expect(original.mode & 0o777).toBe(0o444)
  render(root, [order])
  expect(statSync(path).ino).toBe(original.ino)

  const revised = { ...order, title: "Retry safely" }
  render(root, [revised])
  expect(statSync(path).ino).not.toBe(original.ino)
  const expected = readFileSync(path, "utf8")
  expect(expected).toContain("# Retry safely")
  chmodSync(path, 0o644)
  writeFileSync(path, expected + "stale edit")
  render(root, [revised])
  expect(readFileSync(path, "utf8")).toBe(expected)
  expect(statSync(path).mode & 0o777).toBe(0o444)

  rmSync(tree, { recursive: true })
  render(root, [revised])
  expect(readFileSync(path, "utf8")).toBe(expected)
})

test("a handwritten destination prevents a move without losing either file", () => {
  render(root, [order])
  writeFileSync(file("active"), "notes")
  expect(() => render(root, [{ ...order, state: "active" }])).toThrow()
  expect(existsSync(file("queued"))).toBe(true)
  render(root, [])
  expect(readFileSync(file("active"), "utf8")).toBe("notes")
})

test("neither publication nor cleanup follows links or accepts traversal", () => {
  render(root, [order])
  const target = file("queued")
  symlinkSync(target, file("active"))
  expect(() => render(root, [{ ...order, state: "active" }])).toThrow()
  render(root, [order])
  expect(existsSync(file("active"))).toBe(true)
  unlinkSync(file("active"))
  expect(() => render(root, [{ ...order, name: "../../outside" }])).toThrow()

  rmSync(join(tree, "active"), { recursive: true })
  symlinkSync(join(tree, "queued"), join(tree, "active"))
  expect(() => render(root, [])).toThrow()
  expect(readFileSync(target, "utf8")).toContain(order.contract)
})