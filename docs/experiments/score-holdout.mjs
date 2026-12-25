// Score a saved, tool-free response locally. No subscription calls.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url)))
const cases = load('holdout.json')
const {models, usage, predictions} = load('holdout-result.json')
const predicted = new Map(predictions.map(([id,label]) => [id,label]))
assert.equal(cases.length, predictions.length)
assert.equal(predicted.size, cases.length)
assert.equal(new Set(cases.map(([id])=>id)).size, cases.length)
console.log(models, usage)
for (const prefix of ['H','S','']) {
  const subset = cases.filter(([id]) => id.startsWith(prefix))
  const mismatches = []
  let falseAccepts = 0, correctAccepts = 0
  for (const [id,,,expected] of subset) {
    assert(predicted.has(id))
    const result = predicted.get(id)
    if (expected !== result) mismatches.push({id,expected,result})
    if (result === 'accept') expected === result ? correctAccepts++ : falseAccepts++
  }
  console.log(prefix || 'All', {matches:subset.length-mismatches.length, total:subset.length,correctAccepts,falseAccepts,mismatches})
}
