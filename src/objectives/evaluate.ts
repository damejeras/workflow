import { readFileSync } from "node:fs"

export function digest(value: string) {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex")
}

type Question = { name: string; instructions: string }

async function generate(contract: string, model: string, questions: Question[]): Promise<unknown> {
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
  if ((await proc.exited) !== 0)
    throw new Error("Jev unavailable; no change made. Check OpenCode decision model access.")
  return JSON.parse(raw)?.data?.answers
}

export async function evaluate(contract: string, model: string, ask = generate) {
  const questions: Question[] = JSON.parse(readFileSync(`${import.meta.dir}/questions.json`, "utf8"))
  if (
    questions.length !== 19 ||
    questions.some(q => !q.name?.trim() || !q.instructions?.trim()) ||
    new Set(questions.map(q => q.name)).size !== 19
  )
    throw new Error("Expected 19 distinct Jev questions")
  const answers = await ask(contract, model, questions)
  if (!Array.isArray(answers) || answers.length !== questions.length)
    throw new Error("Expected one Jev answer per question")
  return questions.map(({ name, instructions }) => {
    const answer = answers.find(a => a?.name === name)
    const p = answer?.probability
    if (answer?.type !== "predicate" || !Number.isFinite(p) || p < 0 || p > 1)
      throw new Error(`Missing or invalid Jev answer: ${name}`)
    return { name, instructions, probability: p }
  })
}

export function checkQuality(answers: Awaited<ReturnType<typeof evaluate>>, threshold: number) {
  const low = answers.filter(a => a.probability < threshold)
  if (low.length)
    throw new Error([
      `Jev scores below ${threshold}:`,
      ...low.map(a => `${a.name} (${a.probability}): ${a.instructions}`),
      "Revise --file or use --force for a considered exception. Submit changed input with a new --request ID.",
    ].join("\n"))
}
