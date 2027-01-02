import { lstatSync, realpathSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { copyTemplates } from "./templates"

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

function directoryID(path: string) {
  const dir = lstatSync(path, { bigint: true })
  ensure(dir.isDirectory() && realpathSync(path) === path, `Unsafe project directory: ${path}`)
  return `${dir.dev}:${dir.ino}:${dir.birthtimeNs}`
}

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !key.startsWith("GIT_") ||
      ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM"].includes(key),
  ),
)

async function git(cwd: string, ...args: string[]) {
  const child = Bun.spawn(
    [
      "git",
      "--no-optional-locks",
      "--no-lazy-fetch",
      "--no-replace-objects",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      "-c",
      "submodule.recurse=false",
      ...args,
    ],
    { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  )
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  ensure(code === 0, `${cwd}: git ${args.join(" ")} failed: ${err.trim() || out.trim() || code}`)
  return out.replace(/\n$/, "")
}

export function slug(title: string) {
  if (typeof title !== "string" || title.length > 60 || title.trim() !== title ||
      /[^a-zA-Z0-9 .,'&()+_-]/.test(title)) return
  return title.toLowerCase().match(/[a-z0-9]+/g)?.join("-")
}

export function teamPaths(root: string, repository: string, team: string, title?: string) {
  // Before titles, the assignment key doubled as the checkout name.
  const name = title === undefined ? team : slug(title)
  if (!name) return
  return { branch: "team/" + name, worktree: join(root, "repositories", repository, "team-" + name) }
}

export async function project(root: string, repository: string, team: string, title?: string) {
  ensure(repository && !/[/\\\x00-\x1f]/.test(repository) && ![".", ".."].includes(repository),
    "Expected exact repository folder name")
  const paths = teamPaths(root, repository, team, title)
  ensure(paths, "Invalid assignment title")
  const { branch, worktree } = paths
  const main = join(root, "repositories", repository, "main")
  const common = join(main, ".git")
  const primary = directoryID(common)
  const check = async () => {
    ensure(directoryID(common) === primary &&
      await git(main, "rev-parse", "--show-toplevel") === main &&
      await git(main, "rev-parse", "--path-format=absolute", "--git-common-dir") === common,
      "Expected an ordinary primary checkout")
    return git(main, "rev-parse", "--verify", "HEAD^{commit}")
  }
  await check()
  async function available() {
    ensure(!lstatSync(worktree, { throwIfNoEntry: false }), `Inspect existing team path: ${worktree}`)
    const trees = await git(main, "worktree", "list", "--porcelain", "-z")
    ensure(!trees.split("\0").includes("worktree " + worktree), `Inspect registered worktree: ${worktree}`)
    const refs = await git(main, "for-each-ref", "--format=%(refname)", "refs/heads/" + branch)
    ensure(!refs, `Inspect existing team branch: ${branch}`)
  }
  return {
    main, branch, worktree, available,
    async excerpt(revision: string, at: string) {
      const match = /^([^:\x00-\x1f]+)(?::([1-9]\d*)(?:-([1-9]\d*))?)?$/.exec(at)
      ensure(match && match[1].split("/").every(p => p && p !== "." && p !== ".."), "Invalid location")
      const [, path, start, end = start] = match
      const entry = await git(worktree, "ls-tree", "-z", revision, "--", ":(literal)" + path)
      const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry)
      ensure(blob && entry.slice(blob[0].length) === path + "\0", "Expected a submitted file")
      if (!start) return
      const lines = (await git(worktree, "cat-file", "blob", blob[1])).split("\n")
      const size = await git(worktree, "cat-file", "-s", blob[1])
      ensure(size !== "0" && +start <= +end && +end <= lines.length, "Invalid line range")
      return lines.slice(+start - 1, +end).map((line, i) => (+start + i) + ": " + line).join("\n")
    },
    async candidate() {
      const primary = await check()
      const revision = await git(worktree, "rev-parse", "HEAD")
      ensure(!await git(worktree, "status", "--porcelain", "--untracked-files=all"), "Dirty team checkout")
      if (revision === primary) return { primary, revision, unchanged: true }
      ensure(await git(worktree, "show", "-s", "--format=%P", revision) === primary,
        "Expected one commit directly on current primary")
      const message = await git(worktree, "show", "-s", "--format=%B", revision)
      return { primary, revision, message }
    },
    async prepare(previous?: { base: string; identity: string }, initial = false) {
      const tip = await check()
      if (!previous) {
        // A stale post-checkout command would fail after Git created the branch.
        const keys = await git(main, "config", "--local", "--name-only", "--null", "--list")
        ensure(!keys.split("\0").some(key => key.startsWith("hook.workflow-templates.")),
          "Inspect hook.workflow-templates before delegation. See config/README.md#upgrade")
        // Exclusive reservation also refuses an empty unrelated directory.
        await available()
        mkdirSync(worktree)
        await git(main, "worktree", "add", "-b", branch, worktree, tip)
      }
      const link = join(worktree, ".git")
      const tree = directoryID(worktree)
      ensure(lstatSync(link).isFile(), "Missing worktree link")
      const admin = await git(worktree, "rev-parse", "--absolute-git-dir")
      const identity = [primary, tree, directoryID(admin)].join("/")
      ensure(dirname(admin) === join(common, "worktrees") &&
        resolve(admin, readFileSync(join(admin, "gitdir"), "utf8").trimEnd()) === link &&
        await git(worktree, "rev-parse", "--show-toplevel") === worktree &&
        await git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir") === common &&
        await git(worktree, "symbolic-ref", "HEAD") === "refs/heads/" + branch &&
        (!previous || previous.identity === identity) &&
        (previous && !initial || await git(worktree, "rev-parse", "HEAD") === (previous?.base ?? tip)),
        "Checkout does not match the team")
      if (!previous) copyTemplates(join(root, "templates", repository), worktree)
      return { identity, base: previous?.base ?? tip }
    },
  }
}
