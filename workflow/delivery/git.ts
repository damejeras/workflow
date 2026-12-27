import {
  chmodSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs"
import { rm } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

function fullID(id: string) {
  ensure(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id), `Expected full commit ID: ${id}`)
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const read = (path: string) => readFileSync(path, "utf8")

function directoryID(path: string) {
  const dir = lstatSync(path, { bigint: true })
  ensure(dir.isDirectory() && realpathSync(path) === path, `Unsafe discard directory: ${path}`)
  return `${dir.dev}:${dir.ino}:${dir.birthtimeNs}`
}

// Only directories need write permission. Never chmod a linked file or follow a symlink.
function writableDirectories(path: Buffer) {
  const entry = lstatSync(path)
  if (!entry.isDirectory()) return
  if ((entry.mode & 0o700) !== 0o700) chmodSync(path, entry.mode | 0o700)
  for (const name of readdirSync(path, { encoding: "buffer" })) {
    writableDirectories(Buffer.concat([path, Buffer.from("/"), name]))
  }
}

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !key.startsWith("GIT_") ||
      ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM"].includes(key),
  ),
)

export async function execute(stdin: number | "ignore", cwd: string, ...args: string[]) {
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
    { cwd, env, stdin, stdout: "pipe", stderr: "pipe" },
  )
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  ensure(code === 0, `${cwd}: git ${args.join(" ")} failed: ${err.trim() || out.trim() || code}`)
  return out.replace(/\n$/, "")
}

export function gitProject(root: string, owner: number | "ignore" = "ignore") {
  const git = (cwd: string, ...args: string[]) => execute("ignore", cwd, ...args)
  const workspace = realpathSync(root)
  const trees = join(workspace, "worktrees")
  const main = join(trees, "main")
  const common = join(main, ".git")
  const target = join(common, "objective-primary")
  const run = (...args: string[]) => git(main, ...args)
  const noHooks = ["-c", "core.hooksPath=/dev/null"]
  const mutate = (...args: string[]) => run(...noHooks, ...args)

  async function policy(path: string) {
    // Named hooks still run with core.hooksPath disabled. Allow only the setup hook.
    const hook = join(workspace, ".workflow/hooks/post-checkout")
    const command = await git(path, "rev-parse", "--sq-quote", hook)
    const config = await git(path, "config", "--null", "--list")
    for (const entry of config.split("\0")) {
      const key = entry.split("\n", 1)[0]
      if (
        entry === `hook.workflow-templates.command\n${command}` ||
        entry === "hook.workflow-templates.event\npost-checkout"
      )
        continue
      ensure(
        !/^(hook\.|filter\.|branch\..*\.mergeoptions$|extensions\.partialclone$|remote\..*\.promisor$)/.test(
          key,
        ),
        `${path}: unsafe Git integration setting: ${key}`,
      )
    }
    for (const event of [
      "pre-merge-commit",
      "post-merge",
      "post-checkout",
      "reference-transaction",
      "post-index-change",
    ]) {
      const file = await git(path, "rev-parse", "--path-format=absolute", "--git-path", `hooks/${event}`)
      ensure(!stat(file), `${path}: inspect and remove integration hook ${file}`)
    }
  }

  type Cleanup = { restore: string[]; remove: string[] }

  async function clean(path: string, branch: string, initial?: "prepare" | Cleanup) {
    const local = (...args: string[]) => git(path, ...args)
    await policy(path)
    const actual = await local("symbolic-ref", "--no-recurse", "HEAD")
    ensure(actual === branch, `${path}: expected ${branch}, found ${actual}`)
    const admin = await local("rev-parse", "--absolute-git-dir")
    for (const file of [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "BISECT_START",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
      "index.lock",
    ]) {
      ensure(!stat(join(admin, file)), `${path}: unfinished Git operation (${file})`)
    }
    const flags = await local("ls-files", "-v", "-z")
    ensure(!/(?:^|\0)[a-zS] /.test(flags), `${path}: skip-worktree or assume-unchanged set`)
    const changes = await local(
      "status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none",
    )
    if (initial) {
      // Only accept unstaged copies from this checkout, even if templates have since changed.
      const receipt = join(admin, "workflow-templates")
      const copies = new Map<string, [number, string]>()
      if (stat(receipt)?.isFile()) {
        const { base, files } = JSON.parse(read(receipt))
        ensure(base === await local("rev-parse", "HEAD"), `Unexpected template base at ${path}`)
        for (const [file, mode, digest] of files) copies.set(file, [mode, digest])
      }
      function unchanged(file: string) {
        const original = copies.get(file)
        const copy = join(path, file)
        return !file.includes("\uFFFD") && original && stat(copy)?.isFile() && realpathSync(copy) === copy &&
          original[0] === lstatSync(copy).mode &&
          original[1] === Bun.CryptoHasher.hash("sha256", readFileSync(copy), "hex")
      }
      for (const row of changes.split("\0").filter(Boolean)) {
        ensure(/^( M|\?\?) /.test(row) && unchanged(row.slice(3)), `${path}: dirty checkout:\n${row}`)
        if (initial !== "prepare") {
          const list = row.startsWith("??") ? initial.remove : initial.restore
          list.push(row.slice(3))
        }
      }
      if (initial !== "prepare") {
        const ignored = await local("ls-files", "--others", "--ignored", "--exclude-standard", "-z")
        for (const file of ignored.split("\0").filter(Boolean))
          ensure(unchanged(file), `Preserving ignored file: ${join(path, file)}`)
      }
    } else {
      ensure(!changes, `${path}: dirty checkout:\n${changes}`)
    }
    return local("rev-parse", "--verify", "HEAD^{commit}")
  }

  async function primary() {
    ensure(
      realpathSync(common) === common && stat(common)?.isDirectory(),
      `Expected ordinary checkout at ${main}`,
    )
    ensure((await run("rev-parse", "--show-toplevel")) === main, `Wrong project root: ${main}`)
    ensure(!stat(join(common, "info/grafts")), `Remove Git history grafts before integration: ${common}`)
    if (!stat(target)) {
      const branch = await run("symbolic-ref", "--no-recurse", "HEAD")
      ensure(branch.startsWith("refs/heads/"), `Expected local branch at ${main}`)
      const head = await clean(main, branch)
      try {
        writeFileSync(target, branch, { flag: "wx" })
        return head
      } catch (error) {
        if (!stat(target)) throw error
      }
    }
    return clean(main, read(target))
  }

  function worker(name: string) {
    ensure(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name) && name !== "main", `Invalid worker name: ${name}`)
    const path = join(trees, name)
    const branch = `objective/${name}`
    const ref = `refs/heads/${branch}`
    const receipt = join(common, `objective-worker-${name}.base`)
    const pending = `${receipt}.pending`

    async function tip(mode?: "prepare" | "resume" | Cleanup) {
      ensure(
        realpathSync(path) === path && stat(join(path, ".git"))?.isFile(),
        `Unsafe checkout: ${path}`,
      )
      const admin = await git(path, "rev-parse", "--absolute-git-dir")
      ensure(
        dirname(admin) === join(common, "worktrees") &&
          realpathSync(admin) === admin &&
          resolve(admin, read(join(admin, "gitdir")).trimEnd()) === join(path, ".git") &&
          (await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")) === common &&
          (await git(path, "rev-parse", "--show-toplevel")) === path,
        `Foreign worktree at ${path}`,
      )
      const marker = join(admin, "objective-owner")
      if (mode === "resume")
        ensure(
          (await git(path, "symbolic-ref", "--no-recurse", "HEAD")) === ref,
          "Expected assigned branch",
        )
      const head = mode === "resume" ? await git(path, "rev-parse", "HEAD") : await clean(path, ref, mode)
      if (mode === "prepare" && stat(pending)?.isFile() && !stat(receipt)) {
        const base = read(pending)
        ensure(head === base, `Unexpected tip during preparation: ${head}`)
        if (!stat(marker)) writeFileSync(marker, name, { flag: "wx" })
        ensure(read(marker) === name, `Wrong ownership marker for ${path}`)
        renameSync(pending, receipt)
      }
      ensure(
        stat(receipt)?.isFile() && stat(marker)?.isFile() && read(marker) === name,
        `Missing ownership evidence for ${path}`,
      )
      return head
    }

    async function branchID() {
      return (await run("for-each-ref", "--format=%(objectname) %(symref)", ref)).trimEnd()
    }

    return { name, path, branch, ref, receipt, pending, tip, branchID }
  }

  async function prepare(name: string, base: string) {
    fullID(base)
    const w = worker(name)
    await primary()
    await run("check-ref-format", w.ref)
    ensure((await run("rev-parse", "--verify", `${base}^{commit}`)) === base, `Invalid base ${base}`)
    const existing = await w.branchID()
    if (!stat(w.receipt) && !stat(w.pending)) {
      ensure(!stat(w.path) && !existing, `Existing path or branch is not owned: ${w.path}, ${w.ref}`)
      writeFileSync(w.pending, base, { flag: "wx" })
    }
    ensure(
      read(stat(w.receipt) ? w.receipt : w.pending) === base,
      `Different preparation base recorded for ${name}`,
    )
    if (!stat(w.path)) {
      ensure(!stat(w.receipt), `Prepared worktree disappeared: ${w.path}`)
      ensure(!existing || existing === base, `Unexpected branch tip for ${w.ref}: ${existing}`)
      if (!existing) await mutate("branch", "--no-track", w.branch, base)
      await mutate("worktree", "add", w.path, w.branch)
    }
    ensure((await w.tip("prepare")) === base, `${w.path}: expected prepared base ${base}`)
    return w.path
  }

  async function resume(name: string) {
    const w = worker(name)
    await w.tip("resume")
    return w.path
  }

  async function candidate(name: string, base: string, commit: string) {
    fullID(base)
    fullID(commit)
    const w = worker(name)
    const actual = await w.tip()
    ensure(actual === commit, `${w.path}: expected approved ${commit}, found ${actual}`)
    const headers = (await run("cat-file", "commit", commit)).split("\n\n", 1)[0]
    const parents = headers.split("\n").filter((line) => line.startsWith("parent "))
    ensure(
      parents.length === 1 && parents[0] === `parent ${base}`,
      `Expected exactly one commit on ${base}, found ${parents}`,
    )
    return w.path
  }

  async function verify(name: string, base: string, commit: string, check: string[]) {
    ensure(check[0]?.trim(), "A project verification command is required")
    async function inspect() {
      const head = await primary()
      ensure(head === base, `Primary moved: expected ${base}, found ${head}`)
      return candidate(name, base, commit)
    }
    const cwd = await inspect()
    const child = Bun.spawn(check, {
      cwd,
      env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
      timeout: 900_000,
    })
    const code = await child.exited
    ensure(code === 0, `${cwd}: required check ${check[0]} failed (${code})`)
    await inspect()
  }

  async function land(name: string, base: string, commit: string) {
    await candidate(name, base, commit)
    const head = await primary()
    if (head === commit) return
    ensure(head === base, `Primary moved: expected ${base}, found ${head}`)
    // Fence an orphaned fast-forward, without passing the lock to project checks or checkout hooks.
    await execute(owner, main, ...noHooks, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", commit)
    ensure((await primary()) === commit, `Inspect incomplete integration of ${commit} at ${main}`)
  }

  async function discard(w: ReturnType<typeof worker>, commit: string) {
    const trash = join(trees, `.discard-${w.name}`)
    const ticket = `${w.receipt}.discard`
    const list = (await run("worktree", "list", "--porcelain", "-z")).split("\0\0")
    const registration = list.find((row) => row.startsWith(`worktree ${w.path}\0`))
    ensure(
      !list.some((row) =>
        row.startsWith(`worktree ${w.path}/`) ||
        row.startsWith(`worktree ${trash}/`) ||
        row.startsWith(`worktree ${trash}\0`),
      ),
      `Preserving another worktree inside the discard paths for ${w.path}`,
    )
    if (registration) {
      const fields = registration.split("\0")
      ensure(
        fields.includes(`branch ${w.ref}`) && fields.includes(`HEAD ${commit}`),
        `Unexpected worktree registration at ${w.path}`,
      )
      ensure(!fields.some((field) => field.startsWith("locked")), `Worktree locked: ${w.path}`)
    }

    // Git can delete its ownership metadata even if recursive removal fails.
    // Move the verified directory aside first; its identity survives a partial deletion.
    if (stat(w.path)) {
      ensure(registration && !stat(trash), `Unexpected checkout or discard path for ${w.path}`)
      ensure((await w.tip("resume")) === commit, `Preserving unexpected work at ${w.path}`)
      if (stat(ticket)) unlinkSync(ticket)
      writeFileSync(ticket, `${commit}:${directoryID(w.path)}`, { flag: "wx" })
      renameSync(w.path, trash)
    }
    function verifyTrash() {
      ensure(
        stat(ticket)?.isFile() && read(ticket) === `${commit}:${directoryID(trash)}`,
        `Missing discard evidence for ${trash}`,
      )
    }
    if (registration) {
      verifyTrash()
      await mutate("worktree", "remove", "--force", w.path)
    }
    if (stat(trash)) {
      verifyTrash()
      try {
        await rm(trash, { recursive: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error
        verifyTrash()
        writableDirectories(Buffer.from(trash))
        await rm(trash, { recursive: true })
      }
    }
    if (stat(ticket)) unlinkSync(ticket)
  }

  async function cleanup(name: string, commit: string) {
    fullID(commit)
    const w = worker(name)
    const head = await primary()
    const branch = await w.branchID()
    ensure(!stat(w.pending), `Finish pending preparation before cleanup: ${w.path}`)
    if (!stat(w.receipt) && !stat(w.path) && !branch) return
    ensure(stat(w.receipt)?.isFile(), `No ownership record for ${w.path}`)
    ensure(!branch || branch === commit, `Preserving unexpected work on ${w.ref}: ${branch}`)
    await run("merge-base", "--is-ancestor", commit, head)
    // Only closure queues cleanup. No-change always queues the original preparation
    // base; only a verified landing can queue a different commit, even on old retries.
    const base = read(w.receipt)
    fullID(base)
    if (commit !== base) {
      await discard(w, commit)
    } else if (stat(w.path)) {
      const copies: Cleanup = { restore: [], remove: [] }
      ensure((await w.tip(copies)) === commit, `Preserving unexpected work at ${w.path}`)
      if (copies.restore.length)
        await git(w.path, ...noHooks, "--literal-pathspecs", "restore", "--worktree", "--", ...copies.restore)
      for (const file of copies.remove) unlinkSync(join(w.path, file))
      await mutate("worktree", "remove", w.path)
    }
    if (branch) {
      const list = await run("worktree", "list", "--porcelain", "-z")
      ensure(!list.split("\0").includes(`branch ${w.ref}`), `${w.ref} is still checked out`)
      await mutate("update-ref", "--no-deref", "-d", w.ref, commit)
    }
    unlinkSync(w.receipt)
  }

  return { primary, prepare, resume, verify, land, cleanup }
}
