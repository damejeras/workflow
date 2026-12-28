import { readFileSync } from "node:fs"

export function digest(value: string) {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex")
}

type Question = { name: string; type: "predicate"; instructions: string }

const affirmative = ["outcome", "purpose", "evidence"]
const predicates = [
  ...affirmative, "context", "conflict", "unrelated", "scope", "undefined", "internal", "circular", "exception",
]

// Compare decimal probabilities: 1 - 0.7 admits 0.30000000000000004,
// while 1 - 0.8 rejects 0.2.
function fraction(value: number) {
  const [mantissa, exponent] = value.toExponential().split("e")
  const digits = mantissa.replace(".", "")
  return { numerator: BigInt(digits), denominator: 10n ** BigInt(digits.length - 1 - Number(exponent)) }
}

function confidentFalse(probability: number, threshold: number) {
  const p = fraction(probability)
  const t = fraction(threshold)
  return (p.denominator - p.numerator) * t.denominator >= t.numerator * p.denominator
}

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

export async function evaluate(contract: string, model: string, threshold: number, ask = generate) {
  const questions: Question[] = JSON.parse(readFileSync(`${import.meta.dir}/questions.json`, "utf8"))
  if (
    questions.length !== predicates.length ||
    questions.some((q, i) => q.name !== predicates[i] || q.type !== "predicate" || !q.instructions?.trim())
  )
    throw new Error("Expected the 11 Jev predicates in order")
  const reply = await ask(contract, model, questions)
  if (!Array.isArray(reply) || reply.length !== questions.length)
    throw new Error("Expected one Jev answer per question")
  const answers = questions.map(({ name, instructions }) => {
    const answer = reply.find(a => a?.name === name)
    const p = answer?.probability
    if (answer?.type !== "predicate" || !Number.isFinite(p) || p < 0 || p > 1)
      throw new Error(`Missing or invalid Jev answer: ${name}`)
    const required = affirmative.includes(name)
    const yes = p >= threshold
    const no = confidentFalse(p, threshold)
    return { name, instructions, probability: p, required, passes: required ? yes : no, uncertain: !yes && !no }
  })
  return { threshold, answers }
}

export function checkQuality({ answers, threshold }: Awaited<ReturnType<typeof evaluate>>) {
  const findings = answers.filter(a => !a.passes)
  if (findings.length)
    throw new Error([
      `Jev requires confidence >= ${threshold} for each required answer:`,
      ...findings.map(a =>
        `${a.name} (P(true)=${a.probability}, need ${a.required}${a.uncertain ? ", uncertain" : ""}): ${a.instructions}`,
      ),
      "Revise --file or use --force for a considered exception. Submit changed input with a new --request ID.",
    ].join("\n"))
}
