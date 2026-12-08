import assert from 'node:assert/strict'
import test from 'node:test'
import { subagentBody, subagentForm, subagentProblem } from '../web/src/stores/subagents.js'

const listed = {
  name: 'runner', description: 'Run a snippet.', tools: ['bash'], can_modify: true, interactive: false,
  system_prompt: 'Run it.', source: 'custom', editable: true,
}
const loaded = ['bash', 'read', 'send_channel']

test('fills a form from a listed sub-agent and starts a blank one', () => {
  const form = subagentForm(listed)
  assert.deepEqual(form, { name: 'runner', description: 'Run a snippet.', tools: ['bash'], can_modify: true, interactive: false, system_prompt: 'Run it.' })
  form.tools.push('read')
  assert.deepEqual(listed.tools, ['bash'])
  assert.deepEqual(subagentForm(null), { name: '', description: '', tools: [], can_modify: false, interactive: false, system_prompt: '' })
})

test('trims a form into the request body', () => {
  assert.deepEqual(subagentBody({
    name: ' runner ', description: ' Run a snippet. ', tools: ['bash', 'read'], can_modify: 1, interactive: 0, system_prompt: ' Run it. ',
  }), {
    name: 'runner', description: 'Run a snippet.', tools: ['bash', 'read'], can_modify: true, interactive: false, system_prompt: 'Run it.',
  })
})

test('accepts a draft the adapter would take', () => {
  const body = subagentBody(subagentForm(listed))
  assert.equal(subagentProblem(body, { existing: ['fork'], loaded }), '')
  assert.equal(subagentProblem(body, { existing: ['fork', 'runner'], loaded, replacing: 'runner' }), '')
  assert.equal(subagentProblem({ ...body, name: '_draft2' }, { existing: ['fork'], loaded }), '')
})

test('names the first problem with a draft', () => {
  const check = changes => subagentProblem(
    subagentBody({ ...subagentForm(listed), ...changes }), { existing: ['fork', 'runner'], loaded },
  )
  assert.match(check({ name: '' }), /letters, digits and underscores/)
  assert.match(check({ name: 'my agent' }), /letters, digits and underscores/)
  assert.match(check({ name: '2fast' }), /letters, digits and underscores/)
  assert.match(check({ name: 'x'.repeat(41) }), /letters, digits and underscores/)
  assert.match(check({}), /already exists/)
  assert.match(check({ name: 'other', description: '  ' }), /Describe/)
  assert.match(check({ name: 'other', tools: ['bash', 'python'] }), /not loaded on this Creature: python/)
})
