import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeMessage } from '../web/src/stores/chat.js'
import { presentTool, setToolGroupExpanded, toolGroupExpanded, toolGroupStatus, transcriptEntries } from '../web/src/stores/toolTranscript.js'

const call = (id, turn = '1:1', state = 'done') => ({ id, role: 'tool', turn, state, content: '' })

test('groups adjacent calls within a turn and leaves assistant text in chronological order', () => {
  const messages = [
    { id: 'begin', role: 'assistant' }, call('glob'), call('bash', '1:1', 'running'),
    { id: 'continue', role: 'assistant' }, call('edit', '1:1', 'failed'), call('write', '1:1', 'interrupted'),
    call('next-branch', '1:2'), call('next-turn', '2:1'),
    { id: 'clear', role: 'context' }, call('after-clear', '2:1'),
  ]
  const entries = transcriptEntries(messages)
  assert.deepEqual(entries.map(entry => entry.calls?.map(row => row.id) || entry.row.id), [
    'begin', ['glob', 'bash'], 'continue', ['edit', 'write'], ['next-branch'], ['next-turn'], 'clear', ['after-clear'],
  ])
  assert.deepEqual(toolGroupStatus(entries[1].calls).map(status => status.label), ['1 running'])
  assert.deepEqual(toolGroupStatus(entries[3].calls).map(status => status.label), ['1 failed', '1 interrupted'])
})

test('defaults to collapsed and keeps disclosures when tool history prepends an earlier call', () => {
  const messages = [call('bash', '1:1', 'running')]
  assert.equal(toolGroupExpanded(messages), false)
  messages[0].expanded = true
  messages.push(call('edit'))
  assert.equal(toolGroupExpanded(messages), true)
  setToolGroupExpanded(messages, false)
  assert.equal(toolGroupExpanded(messages), false)
  assert.equal(messages[0].expanded, true)
  setToolGroupExpanded(messages, true)
  mergeMessage(messages, { ...call('bash'), content: 'done' })
  messages.unshift(call('earlier'))
  const [{ calls }] = transcriptEntries(messages)
  assert.equal(toolGroupExpanded(calls), true)
  assert.equal(calls[1].expanded, true)
  assert.equal(calls[1].state, 'done')
  assert.equal(calls[0].expanded, undefined)
})

test('presents recorded tool data and distinguishes requested edits from an applied diff', () => {
  const bash = presentTool({ by: 'bash', args: '{"command":"pwd\\nls","type":"pwsh"}', content: 'C:\\project' })
  assert.equal(bash.command, 'pwd\nls')
  assert.equal(bash.summary, 'pwd')
  assert.equal(bash.shell, 'pwsh')
  assert.equal(bash.directory, undefined)
  assert.equal(bash.output, 'C:\\project')

  const python = presentTool({ by: 'python', args: { code: 'import os\nprint(os.getcwd())', timeout: 5 }, content: 'C:\\project' })
  assert.equal(python.action, 'Run Python')
  assert.equal(python.code, 'import os\nprint(os.getcwd())')
  assert.equal(python.summary, 'import os')
  assert.equal(python.output, 'C:\\project')
  assert.equal(presentTool({ by: 'python', args: { code: '' }, content: 'No code provided' }).summary, '')

  assert.equal(presentTool({ by: 'read', args: { path: 'main.py', offset: 20, limit: 5 } }).summary, 'main.py · lines 21–25')
  assert.equal(presentTool({ by: 'grep', args: { pattern: 'class ', path: 'src' } }).summary, 'class  in src')
  assert.equal(presentTool({ by: 'write', args: { path: 'main.py' } }).action, 'Write file')

  const diff = '--- a/main.py\n+++ b/main.py\n@@ -1 +1 @@\n-print(1)\n+print(2)'
  const edited = presentTool({ by: 'multi_edit', args: { path: 'main.py', edits: [] }, content: `Edited main.py\n\n${diff}` })
  assert.equal(edited.output, 'Edited main.py')
  assert.deepEqual(edited.preview.lines.map(line => line.kind), ['removed', 'added'])
  assert.equal(edited.requested, '')
  assert.deepEqual(edited.totals, { added: 1, removed: 1 })
  assert.equal(edited.preview.copy, diff)
  const requested = presentTool({ by: 'edit', args: { path: 'main.py', diff }, content: 'File was not updated' })
  assert.equal(requested.preview, undefined)
  assert.equal(requested.requested, diff)
  assert.equal(presentTool({ by: 'plugin_tool', args: '{partial' }).rawArgs, '{partial')
})

test('edit previews use each hunk for numbering and keep unified diff headers in the clipboard', () => {
  const diff = [
    '--- a/notes.txt', '+++ b/notes.txt', '@@ -4,2 +4,3 @@', ' unchanged', '--- actual content',
    '+++ replacement', '+extra line', '@@ -20 +21 @@', '-before', '+after', '',
  ].join('\r\n')
  const message = { by: 'edit', state: 'done', args: { path: 'notes.txt' }, content: diff }
  const edit = presentTool(message)
  assert.deepEqual(edit.preview.lines.map(line => [line.number, line.text]), [
    [4, ' unchanged'], [5, '--- actual content'], [5, '+++ replacement'], [6, '+extra line'], [20, '-before'], [21, '+after'],
  ])
  assert.equal(edit.preview.copy, diff)
  assert.deepEqual(presentTool(message, false).totals, { added: 3, removed: 2 })
  assert.equal(presentTool({ ...message, content: diff.replace('+after\r\n', '') }).totals, null)
})

test('file previews separate the display gutter from copied code and mark the written content', () => {
  const read = presentTool({ by: 'read', state: 'done', args: { path: 'x.txt' }, content:
    '     8→  中文 → x\n     9→\n    10→+text\n\n... (showing lines 8-10 of 12)' })
  assert.deepEqual(read.preview.lines.map(line => line.number), [8, 9, 10])
  assert.equal(read.preview.copy, '  中文 → x\n\n+text')
  assert.equal(read.preview.partial, true)
  for (const verb of ['Created', 'Updated']) {
    const message = { by: 'write', state: 'done', args: { path: 'x.txt', content: 'x\n y' }, content: `${verb} x.txt (2 lines, 4 bytes)` }
    const write = presentTool(message)
    assert.equal(write.preview.copy, 'x\n y')
    assert.deepEqual(write.preview.lines.map(line => line.kind), ['added', 'added'])
    assert.deepEqual(write.totals, { added: 2, removed: 0 })
    assert.deepEqual(presentTool(message, false).totals, write.totals)
  }
  const empty = presentTool({ by: 'write', state: 'done', args: { path: 'x.txt' }, content: 'Created x.txt (0 lines, 0 bytes)' })
  assert.deepEqual(empty.totals, { added: 0, removed: 0 })
  const failed = presentTool({ by: 'write', state: 'failed', args: { path: 'x.txt', content: 'x' }, content: 'Permission denied' })
  assert.equal(failed.preview, null)
  assert.equal(failed.totals, null)
  // A write that left no written content behind shows what it asked for, as an edit without a diff does.
  assert.equal(failed.requested, 'x')
  assert.equal(presentTool({ by: 'write', state: 'running', args: { path: 'x.txt', content: 'x' }, content: '' }).requested, 'x')
  assert.equal(presentTool({ by: 'write', state: 'failed', args: { path: 'x.txt' }, content: 'Permission denied' }).requested, '')
})
