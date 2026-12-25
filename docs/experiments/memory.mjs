// Offline review-intent experiment. Never use these rules to grant permissions.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const rows = JSON.parse(readFileSync(new URL('./reviews.json', import.meta.url)))
assert.equal(new Set(rows.map(([id]) => id)).size, rows.length)

function classify(quote, reply, conservative) {
  const text = reply.trim().toLowerCase().replaceAll('’', "'")
  if (text === 'go') {
    if (!quote) return 'unknown'
    return /\b(test|try|run|measure|implement|compare)\b/i.test(quote) ? 'action' : 'accept'
  }
  if (conservative && /^(yes|yep|agree|ok)\b/.test(text) && /\b(but|except|maybe|unless|instead)\b/.test(text)) return 'unknown'
  if (/^(yes|yep|agree|ok)\b/.test(text)) return 'accept'
  if (text.includes('?')) return 'clarify'
  if (/^(don't think|no thanks|skip)/.test(text)) return 'decline'
  if (/\b(instead|more than|no need|but)\b/.test(text)) return 'revise'
  return 'unknown'
}

function evaluate(useQuote, conservative = false) {
  const statements = new Map()
  const errors = []
  let matches = 0, expected = 0, falseAccepts = 0
  for (const [id, quote, reply, label] of rows) {
    const result = classify(useQuote ? quote : '', reply, conservative)
    if (result === label) matches++
    else errors.push({id, label, result})
    if (label === 'accept') expected++
    if (result === 'accept') {
      if (label !== result) falseAccepts++
      statements.set(id, quote)
    }
  }
  console.log({useQuote, conservative, matches, total:rows.length, expected, accepted:statements.size, falseAccepts, errors})
  return statements
}
evaluate(false)
evaluate(true)
const accepted = evaluate(true, true)
for (const [id, , , label] of rows.slice(-6)) {
  assert.equal(accepted.has(id), label === 'accept', id)
}
console.log('Proposed memory candidates from the latest review:', [...accepted].filter(([id])=>rows.slice(-6).some(r=>r[0]===id)))
