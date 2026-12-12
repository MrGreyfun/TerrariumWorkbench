import assert from 'node:assert/strict'
import test from 'node:test'
import { assignChannelColors, canvasShortcut, connectionType, defaultNodeSize, followGraph, gridPositions, portPairs, resizeNode } from '../web/src/stores/canvas.js'
import { channelMessage, createChat, historyMessages, mergeMessage } from '../web/src/stores/chat.js'

const graph = {
  graph_id: 'graph',
  channels: [{ name: 'review' }],
  creatures: [
    { creature_id: 'a', send_channels: ['review'] },
    { creature_id: 'b', listen_channels: ['review'] },
  ],
  output_edges: [{ edge_id: 'handoff', from: 'a', to_creature_id: 'b' }],
}

test('canvas shortcuts only apply to supported selections and plain key combinations', () => {
  assert.equal(canvasShortcut({ key: 'Delete' }, 'creature'), 'delete')
  assert.equal(canvasShortcut({ key: 'Delete' }, 'channel'), 'delete')
  assert.equal(canvasShortcut({ key: 'Delete' }), null)
  assert.equal(canvasShortcut({ key: 'c', ctrlKey: true }, 'creature'), 'copy')
  assert.equal(canvasShortcut({ key: 'c', ctrlKey: true }, 'channel'), null)
  assert.equal(canvasShortcut({ key: 'v', ctrlKey: true }, null, false), null)
  assert.equal(canvasShortcut({ key: 'V', ctrlKey: true }, null, true), 'paste')
  for (const flag of ['defaultPrevented', 'isComposing', 'repeat', 'altKey', 'shiftKey', 'ctrlKey']) {
    assert.equal(canvasShortcut({ key: 'Delete', [flag]: true }, 'creature'), null)
  }
})

test('each persisted cable can be replayed on the same port pair', () => {
  const edges = portPairs(graph)
  assert.deepEqual(edges.map(connectionType), ['send', 'listen', 'output'])
  assert.deepEqual(edges.map(edge => [edge.sourceHandle, edge.targetHandle]), [
    ['send', 'publish'], ['deliver', 'listen'], ['output', 'input'],
  ])
  assert.equal(connectionType({ ...edges[0], targetHandle: 'input' }), null)
})

test('follows the selected creature when KT splits a graph', () => {
  const split = [
    { ...graph, creatures: [graph.creatures[0]] },
    { ...graph, graph_id: 'split', creatures: [graph.creatures[1]] },
  ]
  assert.equal(followGraph(split, 'graph', 'b'), 'split')
  assert.equal(followGraph(split, 'graph', null), 'graph')
})

test('two senders can each have an output with the same KT edge ID', () => {
  const edges = portPairs({ ...graph, output_edges: [
    { from: 'a', to_creature_id: 'root', edge_id: 'to-root' },
    { from: 'b', to_creature_id: 'root', edge_id: 'to-root' },
  ] }).filter(edge => edge.data.output)
  assert.notEqual(edges[0].id, edges[1].id)
  assert.equal(edges[0].data.output.edge_id, edges[1].data.output.edge_id)
})

test('channel colors stay distinct when channels are reordered or added', () => {
  const names = ['tasks', 'results', 'feedback', 'team_chat', 'report', 'reviewer', 'swe']
  const colors = assignChannelColors(names)
  assert.equal(new Set(Object.values(colors)).size, names.length)
  const updated = assignChannelColors(['an earlier name', ...names.toReversed()], colors)
  assert.equal(new Set(Object.values(updated)).size, names.length + 1)
  for (const name of names) assert.equal(updated[name], colors[name])
})

test('resizing north and west keeps the opposite edges fixed at their original points', () => {
  const start = { x: 40, y: 50, ...defaultNodeSize('creature') }
  assert.deepEqual(resizeNode(start, 'nw', 50, -20, 'creature'), {
    x: 90, y: 30, width: 350, height: 740,
  })
  assert.deepEqual(resizeNode(start, 'w', 990, 50, 'creature'), {
    x: 160, y: 50, width: 280, height: 720,
  })
})

test('the fallback grid restores the original row spacing for partially saved legacy canvases', () => {
  const positions = gridPositions([
    { id: 'first', width: 500, height: 800 },
    { id: 'second', width: 312, height: 92 },
    { id: 'third', width: 460, height: 550 },
    { id: 'fourth', width: 400, height: 720 },
  ])
  assert.equal(positions.second.x - positions.first.x, 500 + 56)
  assert.equal(positions.fourth.y - positions.first.y, 800 + 56)
})

test('recreating a deleted Channel starts without its old draft and leaves other sessions alone', () => {
  const chat = createChat({ value: null })
  try {
    chat.forNode('channel:review', 'one').draft = 'old draft'
    chat.forNode('channel:review', 'two').draft = 'keep this'
    chat.forgetNode('channel:review', 'one')
    assert.equal(chat.forNode('channel:review', 'one').draft, '')
    assert.equal(chat.forNode('channel:review', 'two').draft, 'keep this')
  } finally {
    chat.close()
  }
})

test('a broadcast shared by live and history appears once', () => {
  const messages = []
  const frame = { message_id: 'message-1', content: 'Please review', sender: 'human', timestamp: 100 }
  mergeMessage(messages, channelMessage(frame))
  mergeMessage(messages, channelMessage({ ...frame, _history_key: 'saved-1' }))
  assert.equal(messages.length, 1)
})

test('historical chunks update the live turn without duplicating it', () => {
  const messages = [{ id: 'assistant:2:0', content: 'Hello world', at: 100 }]
  const history = historyMessages([
    { type: 'text', turn_index: 2, content: 'Hello ' },
    { type: 'text', turn_index: 2, content: 'world' },
  ])
  mergeMessage(messages, history[0])
  assert.deepEqual(messages, [{ id: 'assistant:2:0', role: 'assistant', content: 'Hello world', at: 100, turn: '2:0', boundary: undefined }])
})
