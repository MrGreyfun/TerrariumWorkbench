import assert from 'node:assert/strict'
import test from 'node:test'
import { promptSource, visiblePromptLines } from '../web/src/stores/promptSource.js'

const source = [
  '## Function Documentation', '', '# bash', 'Runs a command.', '## Arguments', '  command  ',
  '```markdown', '# Example heading', '```', '',
  '### unknown_tool', 'Fallback description.', '## Arguments', '  path', '',
  '## Execution model', 'Run tools when needed.', '',
].join('\r\n')
const ranges = [
  { startLine: 0, endLine: 14, children: [{ startLine: 2, endLine: 9 }, { startLine: 10, endLine: 14 }] },
  { startLine: 15, endLine: 17 },
]

test('preserves every source line and uses runtime ranges to scope the tool headings', () => {
  const lines = promptSource(source, ranges)
  assert.equal(lines.map(line => line.text + line.eol).join(''), source)
  assert.deepEqual(lines.filter(line => line.fold).map(({ line, fold }) => [line, fold.endLine]), [
    [0, 14], [2, 9], [4, 9], [10, 14], [12, 14], [15, 17],
  ])
  assert.equal(lines[7].fold, undefined)
  const collapsed = new Set([0, 4])
  assert.deepEqual(visiblePromptLines(lines, collapsed).map(row => row.line), [0, 14, 15, 16, 17])
  collapsed.delete(0)
  assert.deepEqual(visiblePromptLines(lines, collapsed).map(row => row.line), [0, 1, 2, 3, 4, 9, 10, 11, 12, 13, 14, 15, 16, 17])
})

test('falls back to heading levels and keeps both lines of a Setext heading when folded', () => {
  const lines = promptSource('Intro\n=====\n  Body.\n\n## Child\nExample.\n\n# Next\nFinish.')
  assert.deepEqual(lines.filter(line => line.fold).map(({ line, fold }) => [line, fold.bodyStart, fold.endLine]), [
    [0, 2, 6], [4, 5, 6], [7, 8, 9],
  ])
  assert.deepEqual(visiblePromptLines(lines, new Set([0])).map(row => row.line), [0, 1, 6, 7, 8])
})
