import assert from 'node:assert/strict'
import test from 'node:test'
import { slashMatches } from '../web/src/stores/slashCommands.js'

test('matches available commands and skills by name and alias in menu order', () => {
  const inventory = {
    commands: [{ name: 'compact', aliases: ['compress'] }, { name: 'clear' }],
    skills: [{ name: 'compare', enabled: true }, { name: 'compress-disabled', enabled: false },
      { name: 'compare-blocked', enabled: true, invocation_blocked: true }, { name: 'compact', enabled: true }],
  }
  const names = draft => slashMatches(draft, inventory).map(item => item.name)
  assert.deepEqual(names('/'), ['compact', 'clear', 'compare'])
  assert.deepEqual(names('/COMPRES'), ['compact'])
  assert.deepEqual(names('/compare '), [])
  assert.deepEqual(names('Text /compact'), [])
})
