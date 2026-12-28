import { expect, test } from "bun:test"
import { checkQuality, evaluate } from "./evaluate"

const names = [
  "outcome", "purpose", "evidence", "context", "conflict", "unrelated",
  "scope", "undefined", "internal", "circular", "exception",
]

test("each predicate independently gates submission at the inclusive decimal boundaries", async () => {
  for (const [threshold, limit, below, above] of [
    [0.7, 0.3, 0.6999999999999998, 0.30000000000000004],
    [0.8, 0.2, 0.7999999999999999, 0.20000000000000004],
  ]) {
    const scores = names.map((name, i) => ({ name, type: "predicate", probability: i < 3 ? threshold : limit }))
    const inspect = () => evaluate("text", "t/j", threshold, async () => scores)
    checkQuality(await inspect())
    for (const [i, score] of scores.entries()) {
      const boundary = score.probability
      score.probability = i < 3 ? below : above
      const evaluation = await inspect()
      expect(evaluation.answers[i].uncertain).toBe(true)
      expect(() => checkQuality(evaluation)).toThrow(score.name)
      score.probability = boundary
    }
  }
})

test("one all-high response fails for all eight defects", async () => {
  let calls = 0
  const evaluation = await evaluate("text", "t/j", 0.7, async (_, __, questions) => {
    calls++
    expect(questions.map(q => q.name)).toEqual(names)
    return questions.map(({ name, type }) => ({ name, type, probability: 0.95 }))
  })
  expect(calls).toBe(1)
  expect(evaluation.answers.filter(a => !a.passes).map(a => a.name)).toEqual(names.slice(3))
  expect(() => checkQuality(evaluation)).toThrow("context")
})
