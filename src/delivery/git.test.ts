import { afterEach, expect, test } from "bun:test"
import { closeSync, openSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gitProject } from "./git"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function run(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(args, { cwd, stderr: "pipe", stdout: "pipe" })
  if (result.exitCode) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

function commit(path: string, content: string) {
  writeFileSync(join(path, "value"), content)
  run(path, "git", "add", "value")
  run(path, "git", "commit", "-qm", content)
  return run(path, "git", "rev-parse", "HEAD")
}

async function fixture() {
  const root = mkdtempSync(join(import.meta.dir, "test workspace-"))
  roots.push(root)
  const main = join(root, "worktrees/main")
  run(root, "git", "init", "-qb", "trunk", main)
  run(main, "git", "config", "user.name", "Test")
  run(main, "git", "config", "user.email", "test@example.org")
  const base = commit(main, "base")
  const project = gitProject(root)
  expect(await project.primary()).toBe(base)
  return { root, main, project, base }
}

test("setup templates, retry across restarts, exact local fast-forward and cleanup", async () => {
  const { root, main, project, base } = await fixture()
  for (const name of ["src/hooks", "src/setup.ts", "bin"])
    cpSync(join(import.meta.dir, "../..", name), join(root, name), { recursive: true })
  mkdirSync(join(root, "templates"))
  writeFileSync(join(root, "templates/AGENTS.md"), "local")
  run(root, "./bin/setup")
  writeFileSync(join(root, "templates/value"), "override")
  const unchanged = await project.prepare("unchanged", base)
  writeFileSync(join(root, "templates/value"), "updated")
  await gitProject(root).cleanup("unchanged", base)
  expect(existsSync(unchanged)).toBe(false)
  const remote = join(root, "origin.git")
  run(root, "git", "init", "--bare", remote)
  run(main, "git", "remote", "add", "origin", remote)
  const worker = await project.prepare("one", base)
  expect(existsSync(join(worker, "AGENTS.md"))).toBe(true)
  expect(await gitProject(root).prepare("one", base)).toBe(worker)
  run(worker, "git", "add", "AGENTS.md")
  const sha = commit(worker, "candidate")
  await project.verify("one", base, sha, ["git", "diff", "--exit-code", sha, "--", "value"])
  await project.land("one", base, sha)
  await gitProject(root).land("one", base, sha)
  expect(await project.primary()).toBe(sha)
  expect(readFileSync(join(main, "value"), "utf8")).toBe("candidate")
  await project.cleanup("one", sha)
  await gitProject(root).cleanup("one", sha)
  expect(existsSync(worker)).toBe(false)
  expect(run(remote, "git", "for-each-ref")).toBe("")
  expect(run(main, "git", "branch", "--list", "objective/one")).toBe("")
})

test("cleanup refuses an advanced branch and resumes between worktree and ref removal", async () => {
  const { root, main, project, base } = await fixture()
  const worker = await project.prepare("change", base)
  const sha = commit(worker, "landed")
  await project.land("change", base, sha)
  const extra = commit(worker, "later")
  await expect(project.cleanup("change", sha)).rejects.toThrow("unexpected work")
  expect(run(worker, "git", "rev-parse", "HEAD")).toBe(extra)
  run(worker, "git", "reset", "--hard", sha)
  run(main, "git", "worktree", "remove", worker)
  await gitProject(root).cleanup("change", sha)
  expect(run(main, "git", "branch", "--list", "objective/change")).toBe("")
})

test("interrupted discard resumes only in the verified directory, even without Git metadata", async () => {
  const { root, main, project, base } = await fixture()
  const worker = await project.prepare("cut", base)
  const sha = commit(worker, "candidate")
  await project.land("cut", base, sha)
  const other = join(root, "worktrees/other")
  run(main, "git", "worktree", "add", "-b", "other", other, sha)
  mkdirSync(join(worker, "cache"))
  writeFileSync(join(worker, "cache/output"), "discard")
  chmodSync(join(worker, "cache"), 0o555)

  // Lose the response after Git has removed the registration.
  writeFileSync(join(root, "git"), `#!/bin/sh
"$REAL_GIT" "$@" || exit 1
case " $* " in *" worktree remove "*) echo interrupted >&2; exit 1;; esac
`, { mode: 0o755 })
  const result = Bun.spawnSync([process.execPath, "-e", `
    import { gitProject } from "./git"
    await gitProject(process.env.ROOT).cleanup("cut", process.env.COMMIT)
  `], {
    cwd: import.meta.dir,
    env: { ...process.env, REAL_GIT: Bun.which("git")!, PATH: root + ":" + process.env.PATH, ROOT: root, COMMIT: sha },
  })
  expect(result.stderr.toString()).toContain("interrupted")
  const trash = join(root, "worktrees/.discard-cut")
  rmSync(join(trash, ".git"))
  renameSync(trash, join(root, "saved"))
  mkdirSync(trash)
  writeFileSync(join(trash, "private"), "keep")
  await expect(gitProject(root).cleanup("cut", sha)).rejects.toThrow("discard evidence")
  expect(readFileSync(join(trash, "private"), "utf8")).toBe("keep")
  renameSync(trash, join(root, "unrelated"))
  renameSync(join(root, "saved"), trash)
  await gitProject(root).cleanup("cut", sha)
  expect(existsSync(trash)).toBe(false)
  expect(run(main, "git", "branch", "--list", "objective/cut")).toBe("")
  expect(run(other, "git", "rev-parse", "HEAD")).toBe(sha)
})

test("mandatory check runs in worker with literal argv; reject dirty result and changed approval", async () => {
  const { root, project, base } = await fixture()
  const worker = await project.prepare("check", base)
  const sha = commit(worker, "candidate")
  const owner = openSync(join(root, "daemon.lock"), "w+")
  try {
    await gitProject(root, owner).verify("check", base, sha, ["sh", "-c", "test /proc/self/fd/0 -ef /dev/null"])
  } finally {
    closeSync(owner)
  }
  await expect(project.verify("check", base, sha, [])).rejects.toThrow("required")
  await expect(project.verify("check", base, sha, ["false"])).rejects.toThrow("failed")
  await expect(project.verify("check", base, sha, ["touch", "a; b"])).rejects.toThrow("dirty")
  rmSync(join(worker, "a; b"))
  const extra = commit(worker, "extra")
  await expect(project.land("check", base, sha)).rejects.toThrow("expected approved")
  await expect(project.verify("check", base, extra, ["true"])).rejects.toThrow("exactly one")
  await expect(project.cleanup("check", extra)).rejects.toThrow("is-ancestor")
  expect(await project.primary()).toBe(base)
})

test("primary switch, partial landing and conflicting tip all stop delivery", async () => {
  const { root, main, project, base } = await fixture()
  const worker = await project.prepare("change", base)
  const sha = commit(worker, "worker")
  run(main, "git", "switch", "-qc", "other")
  await expect(gitProject(root).land("change", base, sha)).rejects.toThrow("refs/heads/trunk")
  run(main, "git", "switch", "-q", "trunk")
  run(main, "git", "update-ref", "HEAD", sha)
  await expect(project.land("change", base, sha)).rejects.toThrow("dirty")
  run(main, "git", "update-ref", "HEAD", base)
  const conflict = commit(main, "primary")
  await expect(project.land("change", base, sha)).rejects.toThrow("Primary moved")
  expect(await project.primary()).toBe(conflict)
})

test("refuse named and filesystem hooks before local integration", async () => {
  const { root, main, project, base } = await fixture()
  const worker = await project.prepare("hook", base)
  const sha = commit(worker, "change")
  const hook = join(main, ".git/hooks/post-merge")
  const signal = join(root, "ran")
  writeFileSync(hook, `#!/bin/sh\ntouch "${signal}"\n`)
  chmodSync(hook, 0o755)
  await expect(project.land("hook", base, sha)).rejects.toThrow("integration hook")
  rmSync(hook)
  run(main, "git", "config", "hook.release.command", `touch "${signal}"`)
  run(main, "git", "config", "hook.release.event", "post-merge")
  await expect(project.land("hook", base, sha)).rejects.toThrow("unsafe")
  expect(existsSync(signal)).toBe(false)
  expect(run(main, "git", "rev-parse", "HEAD")).toBe(base)
})

test("preserve foreign and ignored work; resume no-change cleanup after removal", async () => {
  const { root, main, project, base } = await fixture()
  await expect(project.prepare("../other", base)).rejects.toThrow("Invalid")
  run(main, "git", "worktree", "add", "-b", "objective/user", "../user", base)
  await expect(project.prepare("user", base)).rejects.toThrow("not owned")
  await expect(project.cleanup("user", base)).rejects.toThrow("ownership")
  const worker = await project.prepare("same", base)
  writeFileSync(join(main, ".git/info/exclude"), "/private\n")
  writeFileSync(join(worker, "private"), "unique")
  await expect(project.cleanup("same", base)).rejects.toThrow("ignored file")
  expect(readFileSync(join(worker, "private"), "utf8")).toBe("unique")
  rmSync(join(worker, "private"))
  run(main, "git", "worktree", "remove", worker)
  await gitProject(root).cleanup("same", base)
  expect(run(main, "git", "branch", "--list", "--format=%(refname:short)", "objective/*")).toBe("objective/user")
})
test("fast-forward preserves a colliding ignored primary file", async () => {
  const { main, project, base } = await fixture()
  writeFileSync(join(main, ".git/info/exclude"), "/private\n")
  writeFileSync(join(main, "private"), "unique")
  const worker = await project.prepare("collision", base)
  writeFileSync(join(worker, "private"), "candidate")
  run(worker, "git", "add", "-f", "private")
  const sha = commit(worker, "change")
  await expect(project.land("collision", base, sha)).rejects.toThrow()
  expect(readFileSync(join(main, "private"), "utf8")).toBe("unique")
  expect(await project.primary()).toBe(base)
})

test("replacement checkout with matching path, branch and base is preserved", async () => {
  const { main, project, base } = await fixture()
  const worker = await project.prepare("same", base)
  run(main, "git", "worktree", "remove", worker)
  run(main, "git", "worktree", "add", worker, "objective/same")
  await expect(project.cleanup("same", base)).rejects.toThrow("ownership")
  expect(existsSync(worker)).toBe(true)
})