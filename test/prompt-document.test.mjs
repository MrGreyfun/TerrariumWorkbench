import assert from 'node:assert/strict'
import test from 'node:test'
import { promptDocument } from '../web/src/stores/promptDocument.js'

const sections = {
  base: 'You are root.',
  framework: '## Tools\n- bash\n\n## Execution model\nAnswer in one line.',
  graph: '<!-- runtime-graph -->\nteam_chat\n<!-- /runtime-graph -->',
  appends: ['Extra.'],
  text: 'You are root.\n\n## Tools\n- bash\n\n## Execution model\nAnswer in one line.\n\n<!-- runtime-graph -->\nteam_chat\n<!-- /runtime-graph -->\n\nExtra.',
  framework_complete: true,
  overridden: false,
}

test('lists the locked parts after the editable text in prompt order', () => {
  const document = promptDocument(sections)
  assert.deepEqual(document.locked.map(part => [part.id, part.title, part.flag]), [
    ['framework', 'Framework sections', ''],
    ['graph', 'Graph topology', 'Refreshed on topology changes'],
    ['appends', 'Appended content', ''],
  ])
  assert.equal(document.locked[0].text, sections.framework)
  assert.equal(document.incomplete, false)
  assert.equal(document.overridden, false)
})

test('uses the runtime sections when the editable text contains template variables', () => {
  const document = promptDocument({ ...sections, base: 'You are {{ agent_name }}.', managed_sections: [
    { owner: 'mcp', text: '## Tool inventory\nA tool.' },
    { owner: 'runtime-graph', text: sections.graph },
  ] })
  assert.equal(document.incomplete, false)
  assert.deepEqual(document.locked.map(part => part.id), ['framework', 'managed-mcp', 'graph', 'appends'])
  assert.ok(!document.locked.map(part => part.text).join('\n').includes('You are root.'))
})

test('omits the combined framework from older adapters and keeps known sections', () => {
  const document = promptDocument({
    ...sections, framework_complete: undefined, base: 'You are {{ agent_name }}.', framework: sections.text,
  })
  assert.equal(document.incomplete, true)
  assert.deepEqual(document.locked.map(part => part.id), ['graph', 'appends'])
})

test('reports an override and omits the parts a prompt does not have', () => {
  const document = promptDocument({ base: 'Editable.', framework: 'Only this.', graph: '', appends: [], text: 'Only this.', overridden: true })
  assert.deepEqual(document.locked, [])
  assert.equal(document.overridden, true)
  assert.deepEqual(promptDocument(null), { locked: [], incomplete: false, overridden: false })
})

test('passes the original text and line ranges through for display and copying', () => {
  const framework = '\n## Tools\r\n  - bash  \r\n'
  const ranges = [{ startLine: 1, endLine: 3, children: [] }]
  const [part, graph, appends] = promptDocument({
    ...sections, framework, framework_ranges: ranges, appends: ['One\n', ' Two '],
  }).locked
  assert.equal(part.text, framework)
  assert.equal(part.ranges, ranges)
  assert.equal(graph.text, sections.graph)
  assert.equal(appends.text, 'One\n\n\n Two ')
})
