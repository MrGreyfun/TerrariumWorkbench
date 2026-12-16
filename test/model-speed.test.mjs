import test from 'node:test'
import assert from 'node:assert/strict'
import { importDefaultChoices, presetSpeed } from '../web/src/stores/presetControls.js'
import { speedControl, variationChoices, withSpeed, withReasoningChoice, reasoningControl } from '../web/src/stores/modelReasoning.js'

const preset = { provider: 'test', name: 'model', variation_groups: {
  speed: { normal: {}, fast: { service_tier: 'priority' } },
  reasoning: { high: { reasoning_effort: 'high' }, ultra: { reasoning_effort: 'ultra' } },
} }

test('speed, context and reasoning remain independent', () => {
  const base = 'test/model@context=1m,reasoning=high'
  const fast = withSpeed(base, 'fast')
  assert.equal(withSpeed(fast, ''), base)
  const control = reasoningControl([preset], fast)
  assert.equal(withReasoningChoice(fast, control, ''), 'test/model@context=1m,speed=fast')
  assert.deepEqual(variationChoices(withReasoningChoice(fast, control, 'ultra'), preset),
    { context: '1m', speed: 'fast', reasoning: 'ultra' })
  assert.deepEqual(variationChoices('test/model@fast', preset), { speed: 'fast' })
})

test('speed visibility and explicit normal follow model capabilities', () => {
  assert.equal(speedControl({}), null)
  assert.equal(speedControl(preset).fast, false)
  assert.equal(speedControl(preset, 'fast').next, '')
  for (const fields of [{ service_tier: 'priority' }, { extra_body: { service_tier: 'priority' } }]) {
    assert.equal(speedControl({ ...preset, ...fields }).next, 'normal')
    assert.equal(speedControl({ ...preset, ...fields }, 'normal').fast, false)
  }
})

function draft(groups = {}, extra = {}) {
  return {
    reasoning_effort: '', service_tier: '',
    advanced: { variation_groups: JSON.stringify(groups), extra_body: JSON.stringify(extra) },
  }
}

test('speed support and default speed edit only the matching provider fields', () => {
  for (const [name, path] of [['codex', 'service_tier'], ['openai', 'extra_body.service_tier']]) {
    const groups = { reasoning: preset.variation_groups.reasoning }
    const editor = draft(groups, { keep: true })
    const speed = () => presetSpeed(editor, { name })
    assert.equal(speed().supported, false)
    speed().setSupported(true)
    assert.equal(speed().fast, false)
    assert.deepEqual(JSON.parse(editor.advanced.variation_groups).speed, { normal: {}, fast: { [path]: 'priority' } })
    speed().select(true)
    assert.equal(speed().fast, true)
    assert.equal(editor.service_tier, name === 'codex' ? 'priority' : '')
    assert.equal(JSON.parse(editor.advanced.extra_body).service_tier, name === 'openai' ? 'priority' : undefined)
    speed().select(false)
    assert.equal(speed().fast, false)
    assert.equal(speed().supported, true)
    speed().select(true)
    speed().setSupported(false)
    assert.deepEqual(JSON.parse(editor.advanced.variation_groups), groups)
    assert.deepEqual(JSON.parse(editor.advanced.extra_body), { keep: true })
    assert.equal(editor.service_tier, '')
  }
})

test('imported selectors seed the draft and keep other parameters out of the merge', () => {
  const groups = {
    effort: { xhigh: { 'extra_body.reasoning.effort': 'xhigh' } },
    speed: { normal: {}, fast: { 'extra_body.service_tier': 'priority' } },
  }
  const editor = draft(groups, { reasoning: { summary: 'auto' } })
  const selector = 'openai/model@xhigh,speed=fast,context=1m'
  assert.deepEqual(importDefaultChoices(editor, { name: 'openai' }, selector), { selector, groups: ['effort', 'speed'] })
  assert.deepEqual(JSON.parse(editor.advanced.extra_body), {
    reasoning: { summary: 'auto', effort: 'xhigh' }, service_tier: 'priority',
  })
  importDefaultChoices(editor, { name: 'openai' }, 'openai/model@speed=normal')
  assert.equal(JSON.parse(editor.advanced.extra_body).service_tier, undefined)
})

test('custom speed mappings, unknown transports and non-priority tiers are preserved', () => {
  const custom = draft({ speed: { fast: { 'extra_body.custom': true }, auto: {} } })
  const special = { ...draft(), service_tier: 'flex' }
  for (const [editor, name] of [[custom, 'openai'], [special, 'codex'], [draft(), 'other']]) {
    const before = structuredClone(editor)
    const speed = presetSpeed(editor, { name })
    assert.equal(speed.editable, false)
    speed.select(true)
    speed.setSupported(!speed.supported)
    assert.equal(importDefaultChoices(editor, { name }, name + '/test@speed=fast'), undefined)
    assert.deepEqual(editor, before)
  }
})
