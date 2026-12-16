import test from 'node:test'
import assert from 'node:assert/strict'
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
