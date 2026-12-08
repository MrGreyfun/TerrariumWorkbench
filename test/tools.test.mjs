import assert from 'node:assert/strict'
import test from 'node:test'
import { toolCounts, toolGroups } from '../web/src/stores/tools.js'

const tool = (name, kind, description = '') => ({ name, enabled: true, description, origin: { kind, name: '', label: kind }, warning: '' })
const tools = [
  tool('bash', 'builtin', 'Run a shell command.'),
  tool('read', 'builtin', 'Read a file.'),
  tool('drive_status', 'runtime', 'Show a drive.'),
  tool('slack_post', 'plugin', 'Post to Slack.'),
  tool('mcp_search', 'mcp', 'Search the web.'),
]

test('groups tools by origin in the order KT lists its origin kinds', () => {
  assert.deepEqual(toolGroups(tools).map(group => [group.kind, group.label, group.tools.map(item => item.name)]), [
    ['builtin', 'Built-in', ['bash', 'read']],
    ['plugin', 'Plugin', ['slack_post']],
    ['mcp', 'MCP', ['mcp_search']],
    ['runtime', 'Runtime', ['drive_status']],
  ])
})

test('matches a query against names and descriptions, ignoring case', () => {
  assert.deepEqual(toolGroups(tools, 'FILE').map(group => group.tools.map(item => item.name)), [['read']])
  assert.deepEqual(toolGroups(tools, 'slack').map(group => group.kind), ['plugin'])
  assert.deepEqual(toolGroups(tools, '  ').length, 4)
  assert.deepEqual(toolGroups(tools, 'nothing'), [])
})

test('files a tool with an unknown origin under built-in', () => {
  assert.deepEqual(toolGroups([tool('odd', 'elsewhere')]).map(group => group.kind), ['builtin'])
})

test('counts the tools that are on and off', () => {
  assert.deepEqual(toolCounts(tools, { bash: true, read: false, drive_status: true, slack_post: true, mcp_search: false }), { on: 3, off: 2 })
  assert.deepEqual(toolCounts([], {}), { on: 0, off: 0 })
})
