import { readFileSync } from "node:fs"

export function digest(value: string) {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex")
}

type Question = { name: string; type: "predicate"; instructions: string }

const predicates = [
  { name: "outcome", required: true, concern: "The intended result may be unclear." },
  { name: "purpose", required: true, concern: "The reason for the work may be unclear." },
  { name: "evidence", required: true, concern: "A required result may be hard to verify independently." },
  { name: "context", required: false, concern: "Information needed to check the work may be inaccessible." },
  { name: "conflict", required: false, concern: "Requirements may conflict." },
  { name: "unrelated", required: false, concern: "The work may span separate problems." },
  { name: "scope", required: false, concern: "The boundaries of the work may be unclear." },
  { name: "undefined", required: false, concern: "An acceptance rule may depend on personal judgment." },
  { name: "internal", required: false, concern: "An implementation choice may be unnecessarily restricted." },
  { name: "circular", required: false, concern: "The implementation may define its own success." },
  { name: "exception", required: false, concern: "It may be unclear which cases qualify for special treatment." },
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

async function generate(contract: string, model: string, questions: Question[], retry = true): Promise<unknown> {
  const [providerID, id] = model.split("/")
  const payload = { model: { providerID, id }, input: [{ type: "text", text: contract }], questions }
  const proc = Bun.spawn(
    ["opencode", "api", "experimental.generate.decisions", "--data", JSON.stringify(payload)],
    {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    },
  )
  const [raw, error] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  if (await proc.exited && retry && /404/.test(error)) {
    await Bun.sleep(500)
    return generate(contract, model, questions, false)
  }
  if ((await proc.exited) !== 0)
    throw new Error("Jev unavailable; no change made. Check OpenCode decision model access.")
  return JSON.parse(raw)?.data?.answers
}

export async function evaluate(contract: string, model: string, threshold: number, ask = generate) {
  const questions: Question[] = JSON.parse(readFileSync(`${import.meta.dir}/questions.json`, "utf8"))
  if (
    questions.length !== predicates.length ||
    questions.some((q, i) => q.name !== predicates[i].name || q.type !== "predicate" || !q.instructions?.trim())
  )
    throw new Error("Expected the 11 Jev predicates in order")
  const reply = await ask(contract, model, questions)
  if (!Array.isArray(reply) || reply.length !== questions.length)
    throw new Error("Expected one Jev answer per question")
  const concerns: string[] = []
  for (const { name, required, concern } of predicates) {
    const answer = reply.find(a => a?.name === name)
    const p = answer?.probability
    if (answer?.type !== "predicate" || !Number.isFinite(p) || p < 0 || p > 1)
      throw new Error("Missing or invalid Jev answer")
    const passes = required ? p >= threshold : confidentFalse(p, threshold)
    if (!passes) concerns.push(concern)
  }
  return concerns
}
