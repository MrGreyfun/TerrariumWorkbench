import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { blockIdsFor } from '../web/src/ktui/blockId.js'
import { ExprError, evaluate, interpolate } from '../web/src/ktui/expr.js'
import { MarkupError, convertMarkup, splitMarkup } from '../web/src/ktui/markup.js'
import { repairSpec } from '../web/src/ktui/repair.js'
import { validateSpec } from '../web/src/ktui/validate.js'

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/kt_ui_${name}.json`, import.meta.url), 'utf8'))

test('KT markup fixtures match the backend splitter, converter and validator', () => {
  const data = fixture('markup')
  for (const item of data.split) assert.deepEqual(splitMarkup(item.text), item.segments, item.name)
  for (const item of data.convert) {
    if ('error' in item) {
      assert.throws(() => convertMarkup(item.source), e => e instanceof MarkupError && e.message.includes(item.error), item.name)
    } else {
      assert.deepEqual(convertMarkup(item.source), item.spec, item.name)
      assert.deepEqual(validateSpec(item.spec), [], item.name)
    }
  }
})

test('KT expressions and templates follow the shared evaluation and error fixtures', () => {
  const data = fixture('expressions')
  for (const item of data.cases) {
    const run = () => 'expr' in item ? evaluate(item.expr, data.scope) : interpolate(item.template, data.scope)
    if ('error' in item) assert.throws(run, e => e instanceof ExprError && e.code === item.error)
    else assert.deepEqual(run(), item.value, item.expr ?? item.template)
  }
})

test('a streaming block has no persistent key until closed, and duplicate blocks are independent', () => {
  const block = '<ui><text>你好</text></ui>'
  const parts = splitMarkup(`${block}\n${block}\n<ui><text>Partial`)
  const ids = blockIdsFor(parts)
  assert.match(ids[0], /^[a-f0-9]{8}\.0$/)
  assert.equal(ids[2], ids[0].slice(0, -1) + '1')
  assert.equal(ids[4], null)
  assert.equal(repairSpec(convertMarkup(parts[4].source)).fatal.length, 0)
  assert.deepEqual(splitMarkup('Reply\n<u', { holdPartial: true }), [{ kind: 'markdown', text: 'Reply\n' }])
})
