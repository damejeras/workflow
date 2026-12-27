import { readFileSync } from "node:fs"

export function digest(value: string) {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex")
}

export async function evaluate(contract: string, model: string) {
  const questions: { name: string; instructions: string }[] = JSON.parse(
    readFileSync(`${import.meta.dir}/questions.json`, "utf8"),
  )
  const [providerID, id] = model.split("/")
  const payload = { model: { providerID, id }, input: [{ type: "text", text: contract }], questions }
  const proc = Bun.spawn(
    ["opencode", "api", "experimental.generate.decisions", "--data", JSON.stringify(payload)],
    {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 60_000,
    },
  )
  const raw = await new Response(proc.stdout).text()
  if (await proc.exited)
    throw new Error("Jev unavailable; no change made. Check OpenCode decision model access.")
  const answers = JSON.parse(raw).data?.answers
  return questions.map(({ name, instructions }, index) => {
    const answer = answers?.[index]
    const p = answer?.probability
    if (answer?.name !== name || answer.type !== "predicate" || !Number.isFinite(p) || p < 0 || p > 1)
      throw new Error(`Missing or invalid Jev answer: ${name}`)
    return { name, instructions, probability: p }
  })
}
