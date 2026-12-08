import assert from 'node:assert/strict'
import test from 'node:test'
import { effortLabel, reasoningControl, selectedReasoning, withReasoningChoice } from '../web/src/stores/modelReasoning.js'

const codex = {
  provider: 'codex', name: 'sol', reasoning_effort: 'medium',
  variation_groups: { reasoning: Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(value => [value, { reasoning_effort: value }])) },
}
const other = {
  provider: 'other', name: 'sol', extra_body: { reasoning: { effort: 'light' } },
  variation_groups: { reasoning: { light: { 'extra_body.reasoning.effort': 'light' }, high: { 'extra_body.reasoning.effort': 'high' } } },
}

test('uses the provider-qualified preset options, their order, and documented defaults', () => {
  const catalog = [codex, other]
  const first = reasoningControl(catalog, 'codex/sol')
  const second = reasoningControl(catalog, 'other/sol')
  assert.deepEqual(first.options.map(effortLabel), ['Low', 'Medium', 'High', 'Extra High', 'Max', 'Ultra'])
  assert.deepEqual(second.options.map(effortLabel), ['Light', 'High'])
  assert.equal(first.defaultOption, 'medium')
  assert.equal(second.defaultOption, 'light')
  assert.equal(reasoningControl(catalog, 'unlisted/sol'), null)
  assert.equal(reasoningControl(catalog, 'sol'), null)
})

test('preserves other selector variations when setting and restoring reasoning', () => {
  const control = reasoningControl([codex], 'codex/sol')
  const current = 'codex/sol@speed=fast,reasoning=xhigh,context=1m'
  assert.equal(selectedReasoning(current, control), 'xhigh')
  assert.equal(selectedReasoning('codex/sol@high,speed=fast', control), 'high')
  assert.equal(selectedReasoning('codex/sol', control, 'low'), 'low')
  assert.equal(withReasoningChoice(current, control, 'ultra'), 'codex/sol@speed=fast,context=1m,reasoning=ultra')
  assert.equal(withReasoningChoice(current, control, ''), 'codex/sol@speed=fast,context=1m')
})

test('includes provider thinking toggles and hides controls for presets without reasoning variations', () => {
  const catalog = [{ provider: 'mimo', name: 'model', variation_groups: { thinking: {
    off: { 'extra_body.thinking.type': 'disabled' }, on: { 'extra_body.thinking.type': 'enabled' },
  } } }, { provider: 'other', name: 'model', variation_groups: { speed: { fast: {} } } }]
  const control = reasoningControl(catalog, 'mimo/model')
  assert.deepEqual(control.options.map(effortLabel), ['Off', 'On'])
  assert.equal(withReasoningChoice('mimo/model', control, 'on'), 'mimo/model@thinking=on')
  assert.equal(reasoningControl(catalog, 'other/model'), null)
})
