import assert from 'node:assert/strict'
import test from 'node:test'
import { presetEffort } from '../web/src/stores/presetControls.js'

test('effort names preserve provider spelling and reject ambiguous selectors and duplicates', () => {
  const editor = { advanced: { extra_body: '{}', variation_groups: '{}' } }
  for (const key of ['xhigh', '2.5', 'Custom Level', '快速', '__proto__']) {
    assert.equal(presetEffort(editor).update(key, true), true)
    assert.equal(presetEffort(editor).update(key, true), false)
    assert.equal(JSON.parse(editor.advanced.variation_groups).reasoning[key].reasoning_effort, key)
    presetEffort(editor).select(key)
    assert.equal(presetEffort(editor).update(key, false), true)
    assert.equal(editor.reasoning_effort, '')
  }
  for (const key of ['', '  ', 'a,b', 'a=b', 'a@b']) assert.equal(presetEffort(editor).update(key, true), false)
})

test('nested defaults and supported options round trip independently of other fields', () => {
  const editor = { advanced: { extra_body: '{"reasoning":{"effort":"high","summary":"auto"}}',
    variation_groups: '{"effort":{"high":{"extra_body.reasoning.effort":"high"}},"speed":{"normal":{}}}' } }
  const first = presetEffort(editor)
  assert.equal(first.current, 'high')
  first.update('high', false)
  assert.deepEqual(JSON.parse(editor.advanced.extra_body), { reasoning: { summary: 'auto' } })
  assert.deepEqual(JSON.parse(editor.advanced.variation_groups), { speed: { normal: {} } })
  presetEffort(editor, first).update('ultra', true)
  assert.equal(presetEffort(editor).group, 'effort')
  presetEffort(editor).select('ultra')
  assert.equal(presetEffort(editor).current, 'ultra')
})

test('advanced multi-field mappings remain read only', () => {
  const editor = { advanced: { extra_body: '{}', variation_groups: '{"thinking":{"high":{"a":1,"b":2}}}' } }
  assert.equal(presetEffort(editor).update('high', false), false)
})
