import assert from 'node:assert/strict'
import test from 'node:test'
import { createChat, creatureKey, historyMessages, mergeMessage } from '../web/src/stores/chat.js'
import { clientHello } from '../web/src/stores/chatUi.js'
import { contextStats } from '../web/src/stores/chatStats.js'
import { presentTool } from '../web/src/stores/toolTranscript.js'
import { createTrajectory, projectTrajectory } from '../web/src/stores/trajectory.js'
import { preferences } from '../web/src/stores/preferences.js'

function fixtureChat(t, respond = () => ({ events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } })) {
  const sockets = []
  const originalWindow = globalThis.window
  const originalSocket = globalThis.WebSocket
  globalThis.window = { location: { host: 'localhost:8010', protocol: 'http:' } }
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      sockets.push(this)
    }
    readyState = 1
    sent = []
    send(frame) { this.sent.push(JSON.parse(frame)) }
    close() {}
  }
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
    globalThis.WebSocket = originalSocket
  })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const result = await respond(url, options)
    return result instanceof Response ? result : Response.json(result)
  })
  const graph = { value: { graph_id: 'team', channels: [], creatures: [
    { creature_id: 'root_1', name: 'root' }, { creature_id: 'worker_1', name: 'worker' },
  ] } }
  const chat = createChat(graph)
  t.after(chat.close)
  const receive = frame => sockets[0].onmessage({ data: JSON.stringify({ source: 'root', ...frame }) })
  return { chat, receive, graph, socket: sockets[0], root: creatureKey('root_1'), worker: creatureKey('worker_1') }
}

test('global attention preferences notify once for each live turn and input request', async t => {
  const previous = { ...preferences }
  Object.assign(preferences, { notifyComplete: true, notifyInput: true })
  t.after(() => Object.assign(preferences, previous))
  const { chat, receive } = fixtureChat(t)
  const prompt = { type: 'widget', renderer: 'kt.confirm', event_id: 'live-prompt', interactive: true }
  receive({ ...prompt, event_id: 'replayed-prompt', replay: true })
  receive(prompt)
  receive(prompt)
  const start = { type: 'processing_start', turn_index: 1, branch_id: 1 }
  const end = { ...start, type: 'processing_end' }
  receive({ ...end, replay: true })
  receive(start)
  receive(end)
  receive(end)
  receive(start)
  receive(end)
  assert.deepEqual(chat.toasts.map(item => item.row.spec.text), ['Waiting for your input.', 'Turn finished.'])
})

test('interleaves Bash commands, results and assistant text and deduplicates mirrored and historical tools', async t => {
  const events = [
    { type: 'text', content: 'Checking. ', ts: 1 },
    { type: 'assistant_reasoning', content: 'private', ts: 1.5 },
    { type: 'tool_call', name: 'bash', call_id: 'bash_one', args: { command: 'pwd' }, ts: 2 },
    { type: 'tool_result', name: 'bash', call_id: 'bash_one', output: 'C:\\project', exit_code: 0, ts: 3 },
    { type: 'text', content: 'Done.', ts: 4 },
    { type: 'tool_call', name: 'bash', call_id: 'bash_two', args: { command: 'exit 1' }, ts: 5 },
    { type: 'tool_result', name: 'bash', call_id: 'bash_two', output: 'failed', error: 'failed', exit_code: 1, ts: 6 },
    { type: 'text', content: 'Failure reported.', ts: 7 },
  ].map(event => ({ ...event, turn_index: 1, branch_id: 1 }))
  const { chat, receive, root, worker } = fixtureChat(t, () => ({
    events, messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  }))
  receive({ type: 'processing_start', turn_index: 1, branch_id: 1, ts: .5 })
  receive({ type: 'activity', activity_type: 'assistant_reasoning', detail: 'private', ts: .6 })
  for (const event of events) {
    const type = { tool_call: 'tool_start', tool_result: event.error ? 'tool_error' : 'tool_done' }[event.type]
    if (type) {
      const live = { ...event, job_id: event.call_id, type: 'activity', activity_type: type }
      delete live.call_id
      receive(live)
      receive({ ...live, type })
    } else receive(event)
  }
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => row.role), ['assistant', 'tool', 'assistant', 'tool', 'assistant'])
  assert.deepEqual(rows.filter(row => row.role === 'assistant').map(row => row.content), ['Checking. ', 'Done.', 'Failure reported.'])
  assert.equal(rows[1].args.command, 'pwd')
  assert.equal(rows[1].content, 'C:\\project')
  assert.equal(rows[1].state, 'done')
  assert.equal(rows[3].state, 'failed')
  assert.deepEqual(chat.forNode(worker).messages, [])
})

test('pairs tool results across history pages and preserves loaded full output', async t => {
  const result = { type: 'tool_result', call_id: 'bash_long', name: 'bash', output: 'preview…', ts: 3, _history_detail: 'result-ref' }
  const start = { type: 'tool_call', call_id: 'bash_long', name: 'bash', args: { command: 'cat log' }, ts: 2 }
  const { chat, root } = fixtureChat(t, url => url.includes('/detail?') ? {
    record: { ...result, output: 'Complete command output' },
  } : {
    events: [result], messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  })
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  for (const row of historyMessages([start])) mergeMessage(rows, row)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].state, 'done')
  assert.equal(rows[0].args.command, 'cat log')
  await chat.loadDetail(root, rows[0])
  await chat.loadHistory(root)
  assert.equal(rows[0].content, 'Complete command output')
  assert.equal(Object.keys(rows[0].details).length, 0)
})

test('shows tool calls and results from legacy snapshot history', async t => {
  const { chat, root } = fixtureChat(t, () => ({ events: [], messages: [
    { role: 'assistant', content: '', _history_key: 'call', tool_calls: [{ id: 'c1', function: { name: 'bash', arguments: '{"command":"pwd"}' } }] },
    { role: 'tool', content: '/project', tool_call_id: 'c1', _history_key: 'result' },
  ], history_page: { stream: 'snapshot', history_id: 'legacy' } }))
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  assert.equal(rows.length, 1)
  assert.equal(rows[0].by, 'bash')
  assert.equal(rows[0].content, '/project')
  assert.equal(rows[0].state, 'done')
})

test('recovers the reply boundary when a history page starts after an older tool call', async t => {
  const { chat, root } = fixtureChat(t, url => ({
    events: (url.includes('before=') ? [
      { type: 'text', content: 'Before the command.', ts: 1 },
      { type: 'tool_call', call_id: 'bash_old', name: 'bash', args: { command: 'pwd' }, ts: 2 },
      { type: 'tool_result', call_id: 'bash_old', name: 'bash', output: '/project', ts: 3 },
    ] : [{ type: 'text', content: 'After the command.', ts: 4 }])
      .map(event => ({ ...event, turn_index: 1, branch_id: 1 })),
    messages: [], history_page: { stream: 'events', history_id: 'fixture', before: 'cursor' },
  }))
  await chat.loadHistory(root)
  await chat.loadHistory(root, undefined, true)
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => row.role), ['assistant', 'tool', 'assistant'])
  assert.deepEqual(rows.map(row => row.content), ['Before the command.', '/project', 'After the command.'])
})

test('opens a chat on twenty visible messages instead of one page of events', async t => {
  const textPage = (from, count, before) => ({
    events: Array.from({ length: count }, (_, index) => (
      { type: 'text', content: `message ${from + index}`, ts: from + index, turn_index: from + index, branch_id: 1 }
    )),
    messages: [],
    history_page: { stream: 'events', history_id: 'fixture', before, has_older: true },
  })
  const pages = { '': textPage(100, 2, 'p1'), p1: textPage(200, 6, 'p2'), p2: textPage(300, 30, 'p3'), p3: textPage(400, 5, 'p4') }
  const requested = []
  const { chat, root } = fixtureChat(t, url => {
    const cursor = new URL(url, 'http://localhost').searchParams.get('before') || ''
    if (url.includes('/history')) requested.push(cursor)
    return pages[cursor]
  })
  await chat.loadHistory(root)
  const state = chat.forNode(root)
  assert.deepEqual(requested, ['', 'p1', 'p2'])
  assert.equal(state.messages.length, 38)
  assert.equal(state.history.has_older, true)

  // A later refresh only reads the newest page.
  await chat.loadHistory(root)
  assert.deepEqual(requested, ['', 'p1', 'p2', ''])

  await chat.loadHistory(root, undefined, true)
  assert.deepEqual(requested, ['', 'p1', 'p2', '', 'p3'])
  assert.equal(state.messages.length, 43)
})

test('counts tool calls as neither visible messages nor a reason to stop paging', async t => {
  const tools = Array.from({ length: 25 }, (_, index) => [
    { type: 'tool_call', call_id: `call_${index}`, name: 'bash', args: { command: 'pwd' }, ts: index },
    { type: 'tool_result', call_id: `call_${index}`, name: 'bash', output: '/project', ts: index + .5 },
  ]).flat()
  const requested = []
  const { chat, root } = fixtureChat(t, url => {
    const cursor = new URL(url, 'http://localhost').searchParams.get('before') || ''
    if (url.includes('/history')) requested.push(cursor)
    if (!cursor) return {
      events: [...tools, { type: 'text', content: 'Done.', ts: 30, turn_index: 1, branch_id: 1 }],
      messages: [], history_page: { stream: 'events', history_id: 'fixture', before: 'p1', has_older: true },
    }
    return {
      events: Array.from({ length: 19 }, (_, index) => (
        { type: 'text', content: `message ${index}`, ts: 100 + index, turn_index: 100 + index, branch_id: 1 }
      )),
      messages: [], history_page: { stream: 'events', history_id: 'fixture', before: 'p2', has_older: false },
    }
  })
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  assert.deepEqual(requested, ['', 'p1'])
  assert.equal(rows.length, 45)
  assert.equal(rows.filter(row => row.role !== 'tool').length, 20)
})

test('stops paging for the opening view when an older page fails', async t => {
  let requests = 0
  const { chat, root } = fixtureChat(t, url => {
    if (url.includes('/history')) requests += 1
    if (url.includes('before=')) throw new Error('page unavailable')
    return {
      events: [{ type: 'text', content: 'Only message', ts: 1, turn_index: 1, branch_id: 1 }],
      messages: [], history_page: { stream: 'events', history_id: 'fixture', before: 'p1', has_older: true },
    }
  })
  await chat.loadHistory(root)
  const state = chat.forNode(root)
  assert.equal(requests, 2)
  assert.equal(state.messages.length, 1)
  assert.equal(state.error, 'page unavailable')
  assert.equal(state.history.has_older, true)
})

test('keeps reviewer deliveries between assistant text segments during live output and replay', async t => {
  const events = [
    { type: 'text', content: 'Waiting for reviewer.', ts: 1 },
    { type: 'activity:wire_inbound', delivery_id: 'direct', source_event_type: 'group_send', content: '42', ts: 2 },
    { type: 'activity:wire_inbound', delivery_id: 'handoff', content: 'Review complete', ts: 2 },
    { type: 'text', content: 'Reviewer found 42.', ts: 3 },
  ].map(frame => ({ from: 'reviewer', to: 'root', turn_index: 1, branch_id: 1, ...frame }))
  const { chat, receive, root } = fixtureChat(t, url => ({
    events: url.includes('before=') ? events.slice(0, 3) : events.slice(3),
    messages: [], history_page: { stream: 'events', history_id: 'fixture', before: 'older' },
  }))
  for (const frame of events) {
    const live = frame.type.startsWith('activity:') ? { ...frame, type: 'activity', activity_type: 'wire_inbound' } : frame
    receive(live)
  }
  receive(events[1])
  const expected = ['Waiting for reviewer.', '42', 'Review complete', 'Reviewer found 42.']
  assert.deepEqual(chat.forNode(root).messages.map(row => row.content), expected)
  await chat.loadHistory(root)
  await chat.loadHistory(root, undefined, true)
  assert.deepEqual(chat.forNode(root).messages.map(row => row.content), expected)
  assert.deepEqual(chat.forNode(root).messages.filter(row => row.role === 'inbound').map(row => row.kind), ['Direct message', 'Output handoff'])

  const replay = createChat({ value: { graph_id: 'team', creatures: [{ creature_id: 'root_1', name: 'root' }], channels: [] } })
  t.after(replay.close)
  await replay.loadHistory(root)
  await replay.loadHistory(root, undefined, true)
  assert.deepEqual(replay.forNode(root).messages.map(row => row.content), expected)
})

// Creatures driven by another Creature's output never receive user input, so KT sends their frames
// without a turn number. These cover the chat rows that fall back to something else.
function noTurnChat(t, events = []) {
  return fixtureChat(t, url => url.includes('/turn-state') ? { processing: false, prompts: [] }
    : url.endsWith('/jobs') ? []
    : { events, messages: [], history_page: { stream: 'events', history_id: 'fixture' } })
}

test('shows a streamed reply once for a Creature whose frames carry no turn number', async t => {
  const events = [
    { type: 'tool_call', call_id: 'bash_1', name: 'bash', args: { command: 'git status' }, ts: 101, _history_key: 'events:worker:e1' },
    { type: 'tool_result', call_id: 'bash_1', name: 'bash', output: 'clean', ts: 102, _history_key: 'events:worker:e2' },
    { type: 'text_chunk', content: '文档收尾已完成，并已停止写入。', chunk_seq: 0, ts: 103, _history_key: 'events:worker:e3' },
    { type: 'processing_end', ts: 104, _history_key: 'events:worker:e4' },
  ]
  const { chat, receive, worker } = noTurnChat(t, events)
  const send = frame => receive({ source: 'worker', ...frame })
  send({ type: 'processing_start', ts: 100 })
  send({ type: 'activity', activity_type: 'tool_start', name: 'bash', job_id: 'bash_1', ts: 101 })
  send({ type: 'activity', activity_type: 'tool_done', name: 'bash', job_id: 'bash_1', result: 'clean', ts: 102 })
  send({ type: 'text', content: '文档收尾已完成，', ts: 103 })
  send({ type: 'text', content: '并已停止写入。', ts: 103.1 })
  send({ type: 'processing_end', ts: 104 })
  const replies = () => chat.forNode(worker).messages.filter(row => row.role === 'assistant').map(row => row.content)
  assert.deepEqual(replies(), ['文档收尾已完成，并已停止写入。'])
  // The turn end reloads history, and every later reload reads the same stored copy again.
  await new Promise(resolve => setTimeout(resolve, 0))
  await chat.loadHistory(worker)
  await chat.loadHistory(worker)
  assert.deepEqual(chat.forNode(worker).messages.map(row => row.role), ['tool', 'assistant'])
  assert.deepEqual(replies(), ['文档收尾已完成，并已停止写入。'])
})

test('joins the chunks of a turn the socket joined halfway into one message', async t => {
  const whole = '完整性返修完成，待限定复核，已停止写入。'
  const tail = ['复核', '，', '已', '停', '止', '写', '入', '。']
  const { chat, receive, worker } = noTurnChat(t, [
    { type: 'text_chunk', content: whole, chunk_seq: 0, ts: 202, _history_key: 'events:worker:e1' },
    { type: 'processing_end', ts: 203, _history_key: 'events:worker:e2' },
  ])
  // No processing_start was seen, so the turn has no key until its first chunk opens one.
  tail.forEach((content, index) => receive({ source: 'worker', type: 'text', content, ts: 200 + index / 10 }))
  assert.deepEqual(chat.forNode(worker).messages.map(row => row.content), [tail.join('')])
  receive({ source: 'worker', type: 'processing_end', ts: 203 })
  await new Promise(resolve => setTimeout(resolve, 0))
  // The stored copy holds the whole reply, including the part that was streamed before the socket joined.
  assert.deepEqual(chat.forNode(worker).messages.map(row => row.content), [whole])
})

test('keeps one row when the first chunk of a joined turn lands before its history', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let reads = 0
  const tools = [
    { type: 'tool_call', call_id: 'bash_1', name: 'bash', args: { command: 'git status' }, ts: 101, _history_key: 'events:worker:e1' },
    { type: 'tool_result', call_id: 'bash_1', name: 'bash', output: 'clean', ts: 102, _history_key: 'events:worker:e2' },
  ]
  const { chat, receive, worker } = fixtureChat(t, async url => {
    if (url.includes('/turn-state')) return { processing: true, prompts: [] }
    if (url.endsWith('/jobs')) return []
    if (!url.includes('/history')) return { instance: 'queue', revision: 0, messages: [] }
    // The read the socket opened with is still on its way when the first chunk arrives, and the
    // text of a running turn is not stored yet.
    if (reads++ === 0) await gate
    const events = reads === 1 ? tools : [...tools, { type: 'text_chunk', content: '检查完成，一切正常。', ts: 203, _history_key: 'events:worker:e3' }]
    return { events, messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  const loading = chat.loadHistory(worker)
  receive({ source: 'worker', type: 'text', content: '检查完成，', ts: 200 })
  release()
  await loading
  // The tool the history brought is older than this text, so it anchors the row the chunk opened.
  receive({ source: 'worker', type: 'text', content: '一切正常。', ts: 201 })
  const replies = () => chat.forNode(worker).messages.filter(row => row.role === 'assistant').map(row => row.content)
  assert.deepEqual(replies(), ['检查完成，一切正常。'])
  receive({ source: 'worker', type: 'processing_end', ts: 203 })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(replies(), ['检查完成，一切正常。'])
})

test('reads stored text without a turn number as one row per stretch between boundaries', async t => {
  const events = [
    { type: 'processing_start', ts: 1, _history_key: 'events:worker:e1' },
    { type: 'text_chunk', content: '让我先看看。', chunk_seq: 0, ts: 2, _history_key: 'events:worker:e2' },
    { type: 'plugin_hook_timing', hook: 'pre_tool', ts: 2.5, _history_key: 'events:worker:e3' },
    { type: 'text_chunk', content: '先看配置。', chunk_seq: 1, ts: 3, _history_key: 'events:worker:e4' },
    { type: 'tool_call', call_id: 'read_1', name: 'read', args: { path: 'config.yaml' }, ts: 4, _history_key: 'events:worker:e5' },
    { type: 'tool_result', call_id: 'read_1', name: 'read', output: 'ok', ts: 5, _history_key: 'events:worker:e6' },
    { type: 'text_chunk', content: '配置没问题。', chunk_seq: 2, ts: 6, _history_key: 'events:worker:e7' },
    { type: 'processing_end', ts: 7, _history_key: 'events:worker:e8' },
  ]
  const { chat, worker } = noTurnChat(t, events)
  const rows = () => chat.forNode(worker).messages.map(row => row.role === 'tool' ? row.by : row.content)
  await chat.loadHistory(worker)
  assert.deepEqual(rows(), ['让我先看看。先看配置。', 'read', '配置没问题。'])
  await chat.loadHistory(worker)
  assert.deepEqual(rows(), ['让我先看看。先看配置。', 'read', '配置没问题。'])
})

test('keeps the replies of separate turns apart when frames carry no turn number', async t => {
  const events = [
    { type: 'processing_start', ts: 300, _history_key: 'events:worker:e1' },
    { type: 'text_chunk', content: '收到。', chunk_seq: 0, ts: 301, _history_key: 'events:worker:e2' },
    { type: 'processing_end', ts: 302, _history_key: 'events:worker:e3' },
    { type: 'processing_start', ts: 303, _history_key: 'events:worker:e4' },
    { type: 'text_chunk', content: '收到。SM-007 的限定复核已结束。', chunk_seq: 0, ts: 304, _history_key: 'events:worker:e5' },
    { type: 'processing_end', ts: 305, _history_key: 'events:worker:e6' },
  ]
  const { chat, receive, worker } = noTurnChat(t, events)
  const send = frame => receive({ source: 'worker', ...frame })
  // Both turns stream before either reload lands, and the second reply starts with the first.
  for (const turn of [300, 303]) {
    send({ type: 'processing_start', ts: turn })
    send({ type: 'text', content: events.find(event => event.type === 'text_chunk' && event.ts === turn + 1).content, ts: turn + 1 })
    send({ type: 'processing_end', ts: turn + 2 })
  }
  const replies = () => chat.forNode(worker).messages.map(row => row.content)
  assert.deepEqual(replies(), ['收到。', '收到。SM-007 的限定复核已结束。'])
  await chat.loadHistory(worker)
  assert.deepEqual(replies(), ['收到。', '收到。SM-007 的限定复核已结束。'])
})

test('adopts a streamed reply whose stored copy reaches a later history load', async t => {
  const tools = [
    { type: 'tool_call', call_id: 'bash_1', name: 'bash', args: { command: 'git status' }, ts: 101, _history_key: 'events:worker:e1' },
    { type: 'tool_result', call_id: 'bash_1', name: 'bash', output: 'clean', ts: 102, _history_key: 'events:worker:e2' },
  ]
  let reads = 0
  const { chat, receive, worker } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) return { processing: false, prompts: [] }
    if (url.endsWith('/jobs')) return []
    if (!url.includes('/history')) return { instance: 'queue', revision: 0, messages: [] }
    // The store has not written the reply yet when the turn ends.
    const events = reads++ ? [...tools, { type: 'text_chunk', content: 'Done.', ts: 104, _history_key: 'events:worker:e3' }] : tools
    return { events, messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  receive({ source: 'worker', type: 'processing_start', ts: 100 })
  receive({ source: 'worker', type: 'activity', activity_type: 'tool_start', name: 'bash', job_id: 'bash_1', ts: 101 })
  receive({ source: 'worker', type: 'activity', activity_type: 'tool_done', name: 'bash', job_id: 'bash_1', result: 'clean', ts: 102 })
  receive({ source: 'worker', type: 'text', content: 'Done.', ts: 103 })
  receive({ source: 'worker', type: 'processing_end', ts: 104 })
  await new Promise(resolve => setTimeout(resolve, 0))
  const replies = () => chat.forNode(worker).messages.filter(row => row.role === 'assistant').map(row => row.content)
  assert.deepEqual(replies(), ['Done.'])
  await chat.loadHistory(worker)
  assert.deepEqual(replies(), ['Done.'])
})

test('shows a failed turn once for a Creature whose frames carry no turn number', async t => {
  const failure = { error_type: 'ResponsesWSError', error: 'server_is_overloaded' }
  const { chat, receive, worker } = noTurnChat(t, [
    // The store can write the failure a moment before the socket sends it.
    { type: 'processing_error', ...failure, ts: 300.5, _history_key: 'events:worker:e9' },
  ])
  receive({ source: 'worker', type: 'activity', activity_type: 'processing_error', name: 'unknown',
    detail: '[ResponsesWSError] server_is_overloaded', ...failure, ts: 301 })
  await chat.loadHistory(worker)
  const rows = chat.forNode(worker).messages.filter(row => row.role === 'error')
  assert.deepEqual(rows.map(row => row.content), ['server_is_overloaded'])
})

test('clear confirms or cancels in the addressed Creature and keeps its history', async t => {
  const calls = []
  const { chat, receive, root, worker } = fixtureChat(t, (url, options) => {
    if (url.endsWith('/command-inventory')) return { commands: [{ name: 'clear' }], skills: [] }
    if (url.endsWith('/command')) {
      const body = JSON.parse(options.body)
      calls.push({ url, ...body })
      return body.args === '--force'
        ? { output: 'Conversation cleared.', data: { type: 'notify', message: 'Context cleared' } }
        : { output: 'Clear 10 messages?', data: { type: 'confirm', message: 'Clear this context? History is preserved.', action: 'clear', action_args: '--force' } }
    }
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  receive({ type: 'text', content: 'Earlier answer', turn_index: 1, ts: 1 })
  receive({ type: 'text', source: 'worker', content: 'Worker answer', turn_index: 1, ts: 1 })
  receive({ type: 'activity', activity_type: 'token_usage', context_tokens: 500, ts: 2 })
  await chat.send(root, '/clear')
  const cancelled = chat.forNode(root).messages.at(-1)
  assert.equal(cancelled.commandState, 'pending')
  assert.doesNotMatch(cancelled.content, /action_args/)
  await chat.respondCommand(root, cancelled, false)
  assert.equal(calls.length, 1)
  assert.equal(cancelled.commandState, 'cancelled')
  await chat.send(root, '/clear')
  const confirmed = chat.forNode(root).messages.at(-1)
  await Promise.all([chat.respondCommand(root, confirmed, true), chat.respondCommand(root, confirmed, true)])
  assert.equal(calls.length, 3)
  assert.equal(calls.at(-1).url, '/api/workbench/sessions/team/creatures/root_1/command')
  assert.equal(calls.at(-1).args, '--force')
  assert.equal(confirmed.commandState, 'done')
  receive({ type: 'activity', activity_type: 'context_cleared', messages_cleared: 10, ts: 3 })
  assert.equal(chat.forNode(root).model.context_tokens, 0)
  assert.equal(chat.forNode(root).messages[0].content, 'Earlier answer')
  assert.equal(chat.forNode(root).messages.at(-1).role, 'context')
  assert.equal(chat.forNode(worker).messages[0].content, 'Worker answer')
  const marker = historyMessages([{ type: 'context_cleared', messages_cleared: 10, ts: 3.01 }])[0]
  mergeMessage(chat.forNode(root).messages, marker)
  assert.equal(chat.forNode(root).messages.filter(row => row.role === 'context').length, 1)
})

test('records usage and turn numbers without adding them on history replay', async t => {
  const first = { type: 'token_usage', turn_index: 2, prompt_tokens: 100, cached_tokens: 25, ts: 2 }
  const { chat, receive, root } = fixtureChat(t, () => ({
    events: [first, first], messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  }))
  receive({ type: 'activity', activity_type: 'session_info', branch_view: { 1: 1, 2: 1 }, context_window: 1000, ts: 1 })
  receive(first)
  await chat.loadHistory(root)
  const state = chat.forNode(root)
  assert.equal(state.stats.turns, 2)
  assert.equal(state.stats.cacheHit, 25)
  assert.equal(state.model.context_tokens, 100)
  receive({ type: 'activity', activity_type: 'compact_complete', ts: 3 })
  assert.equal(state.model.context_tokens, 0)
  receive({ type: 'token_usage', turn_index: 3, prompt_tokens: 120, cached_tokens: 0, ts: 4 })
  await chat.loadHistory(root)
  assert.equal(state.stats.turns, 3)
  assert.equal(state.stats.cacheHit, null)
  assert.equal(state.model.context_tokens, 120)
})

test('context usage keeps its last measurement through partial model metadata', async t => {
  const { chat, receive, root } = fixtureChat(t, () => ({
    events: [{ type: 'token_usage', prompt_tokens: 9146, cached_tokens: 8963, ts: 2 }],
    messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  }))
  const state = chat.forNode(root)
  receive({ type: 'activity', activity_type: 'session_info', context_window: 1000000, ts: 3 })
  await chat.loadHistory(root)
  assert.deepEqual(contextStats(state.model), { used: 9146, limit: 1000000, percent: 1 })
  receive({ type: 'model_switched', context_window: 200000, ts: 4 })
  receive({ type: 'session_info', context_tokens: null, ts: 5 })
  assert.deepEqual(contextStats(state.model), { used: 9146, limit: 200000, percent: 5 })
  receive({ type: 'context_cleared', ts: 6 })
  await chat.loadHistory(root)
  assert.deepEqual(contextStats(state.model), { used: 0, limit: 200000, percent: 0 })
})

test('queues images, deduplicates delivery and restores a failed image turn', async t => {
  const events = []
  let sent
  const { chat, receive, socket, root } = fixtureChat(t, (url, options) => {
    if (url.endsWith('/message-queue')) {
      if (options.method === 'POST') sent = JSON.parse(options.body)
      return { instance: 'queue', revision: sent ? 1 : 0, messages: sent ? [
        { id: sent.id, text: 'Look here', image_count: 1, status: 'queued' },
      ] : [] }
    }
    return { events, messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  await chat.loadHistory(root)
  socket.onopen()
  const state = chat.forNode(root)
  const image = { id: 'shot', name: 'shot.png', size: 3, url: 'data:image/png;base64,YWJj' }
  state.attachments = [image]
  state.draft = 'Look here'
  assert.equal(await chat.send(root, state.draft, [image]), true)
  assert.deepEqual(socket.sent, [clientHello])
  assert.deepEqual(sent.content.map(part => part.type), ['text', 'image_url'])
  assert.equal(sent.content[1].image_url.url, image.url)
  assert.deepEqual(state.messageQueue.messages.map(message => message.id), [sent.id])
  assert.deepEqual(state.messages, [])
  const echo = { type: 'user_input', content: sent.content, pending_id: sent.id, turn_index: 2, branch_id: 1, ts: 2 }
  receive(echo)
  assert.deepEqual(state.messageQueue.messages, [])
  events.push(echo, { ...echo, type: 'user_message' })
  await chat.loadHistory(root)
  assert.equal(state.messages.length, 1)
  assert.deepEqual(state.messages[0].images, [{ url: image.url, name: image.name }])
  receive({ type: 'activity', activity_type: 'processing_error', content: 'Could not use this image', turn_index: 2, branch_id: 1, ts: 3 })
  assert.equal(state.rejectedImage.draft, 'Look here')
  assert.equal(state.rejectedImage.attachments[0].size, 3)
  assert.equal(state.rejectedImage.attachments[0].url, image.url)
})

test('shows compaction as one faint line and sub-agent runs as start and result rows', async t => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const events = [
    { type: 'subagent_call', name: 'explorer', job_id: jobId, task: 'Find usages', ts: 1 },
    { type: 'subagent_result', name: 'explorer', job_id: jobId, output: 'Found 3', turns: 2, duration: 4.5, ts: 2 },
    { type: 'compact_complete', round: 1, summary: 'Earlier talk', messages_compacted: 4, ts: 3 },
    { type: 'compact_skipped', round: 2, reason: 'too_short', ts: 4 },
  ]
  const { chat, receive, root } = fixtureChat(t, () => ({
    events, messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  }))
  const start = { id: 'sa1', name: 'explorer', job_id: jobId, task: 'Find usages', ts: 1 }
  const done = { id: 'sa2', name: 'explorer', job_id: jobId, result: 'Found 3', turns: 2, duration: 4.5, ts: 2 }
  receive({ type: 'activity', activity_type: 'subagent_start', ...start })
  receive({ type: 'subagent_start', ...start })
  receive({ type: 'activity', activity_type: 'subagent_done', ...done })
  receive({ type: 'subagent_done', ...done })
  receive({ type: 'activity', activity_type: 'compact_complete', id: 'c1', round: 1, summary: 'Earlier talk', ts: 3 })
  await chat.loadHistory(root)

  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => row.role), ['subagent', 'subagent', 'context'])
  assert.deepEqual(rows.slice(0, 2).map(row => row.phase), ['start', 'result'])
  assert.equal(rows[0].content, 'Find usages')
  assert.equal(rows[1].state, 'done')
  assert.equal(rows[1].turns, 2)
  assert.equal(rows[2].kind, 'compacted')
  assert.equal(rows[2].by, 'Context compacted')
  assert.equal(rows[2].content, '')
})

test('shows a compaction summary stored in a snapshot as the same faint line', async t => {
  const { chat, root } = fixtureChat(t, () => ({ events: [], messages: [
    { role: 'user', content: 'Earlier question', _history_key: 'u1', timestamp: 1 },
    { role: 'assistant', content: '[Previous context summary (compact round 1)] Earlier talk', metadata: { compact_summary: true }, _history_key: 's1', timestamp: 2 },
    { role: 'assistant', content: 'Current answer', _history_key: 'a1', timestamp: 3 },
  ], history_page: { stream: 'snapshot', history_id: 'legacy' } }))
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => row.role), ['user', 'context', 'assistant'])
  assert.equal(rows[1].kind, 'compacted')
  assert.equal(rows[1].content, '')
})

test('marks promoted tool blocks and moves or stops their background jobs', async t => {
  const requests = []
  const jobs = [
    { job_id: 'bash_7', job_type: 'tool', type_name: 'bash', state: 'running', duration: 12.3, output_lines: 40 },
    { job_id: 'bash_8', job_type: 'tool', type_name: 'bash', state: 'running', duration: 1, output_lines: 0 },
    { job_id: 'agent_explorer_1', job_type: 'subagent', type_name: 'explorer', state: 'running', duration: 2, output_lines: 0 },
  ]
  const { chat, receive, root } = fixtureChat(t, (url, options) => {
    requests.push(`${options?.method || 'GET'} ${url}`)
    if (url.endsWith('/jobs')) return jobs
    if (url.includes('/promote/')) return { status: 'promoted' }
    if (url.endsWith('/stop')) return { status: 'cancelled' }
    return {
      events: [
        { type: 'tool_call', call_id: 'bash_7', name: 'bash', args: { command: 'sleep 60' }, ts: 1 },
        { type: 'activity:task_promoted', job_id: 'bash_7', ts: 2 },
      ],
      messages: [], history_page: { stream: 'events', history_id: 'fixture' },
    }
  })
  await chat.loadHistory(root)
  await new Promise(resolve => setTimeout(resolve, 0))
  const state = chat.forNode(root)
  assert.equal(state.messages[0].jobId, 'bash_7')
  assert.equal(state.messages[0].promoted, true)
  assert.deepEqual([...state.promoted], ['bash_7'])
  assert.equal(state.jobs.length, 3)

  receive({ type: 'activity', activity_type: 'background_result', job_id: 'bash_7', ts: 3 })
  assert.equal(state.messages[0].delivered, true)

  assert.equal(await chat.promote(root, 'bash_8'), true)
  assert.equal(await chat.stopJob(root, 'bash_7'), true)
  assert.ok(requests.includes('POST /api/sessions/team/creatures/root_1/promote/bash_8'))
  assert.ok(requests.includes('POST /api/sessions/team/creatures/root_1/tasks/bash_7/stop'))
})

test('switches mode when chat and trajectory locate each other', t => {
  const { chat, root } = fixtureChat(t)
  const state = chat.forNode(root)
  chat.revealRecord(root, 'tool:bash_7')
  assert.equal(state.mode, 'trajectory')
  assert.equal(state.reveal.record, 'tool:bash_7')
  const first = state.reveal.nonce
  assert.equal(chat.takeReveal(root, 'chat', first), null)
  assert.equal(chat.takeReveal(root, 'trajectory', first)?.record, 'tool:bash_7')
  assert.equal(chat.takeReveal(root, 'trajectory', first), null)
  chat.revealMessage(root, { id: 'user:p1' })
  assert.equal(state.mode, 'chat')
  assert.deepEqual({ ...state.reveal, nonce: 0 }, { id: 'user:p1', mode: 'chat', nonce: 0 })
  assert.ok(state.reveal.nonce > first)
  chat.setMode(root, 'trajectory')
  chat.setMode(root, 'chat')
  assert.equal(state.reveal, null)
  chat.revealRecord(root, null)
  assert.equal(state.mode, 'chat')
})

test('lists sub-agent runs by job id and loads a run conversation with its inherited divider', async t => {
  const first = 'agent_explorer_1a2b3c4d'
  const second = 'agent_explorer_5e6f7a8b'
  const solo = 'agent_writer_9c0d1e2f'
  const requests = []
  const { chat, receive, root } = fixtureChat(t, (url, options) => {
    requests.push(`${options?.method || 'GET'} ${url}`)
    if (url.includes('/subagents/conversation')) return {
      name: 'explorer', job_id: first, run: 0, live: true, interactive: false, can_receive: true,
      messages: [
        { role: 'user', content: 'inherited one' },
        { role: 'assistant', content: 'inherited answer' },
        { role: 'user', content: 'Find usages' },
        { role: 'assistant', content: 'Found 3' },
      ],
      meta: { inherited_message_count: 2 },
    }
    if (url.includes('/subagents/explorer/send')) return { status: 'sent', name: 'explorer', job_id: first }
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  receive({ type: 'activity', activity_type: 'subagent_start', id: 'a', name: 'explorer', job_id: first, task: 'Find usages', ts: 1 })
  receive({ type: 'activity', activity_type: 'subagent_start', id: 'b', name: 'explorer', job_id: second, task: 'Find tests', ts: 2 })
  receive({ type: 'activity', activity_type: 'subagent_start', id: 'c', name: 'writer', job_id: solo, task: 'Draft', background: true, ts: 3 })
  receive({ type: 'activity', activity_type: 'subagent_done', id: 'd', name: 'explorer', job_id: second, result: 'Found 2', turns: 2, duration: 4.5, prompt_tokens: 300, cached_tokens: 120, ts: 4 })
  receive({ type: 'activity', activity_type: 'subagent_tool_start', id: 'e', subagent: 'explorer', job_id: first, tool_name: 'grep', detail: 'pattern', ts: 1.5 })
  // A run without a job id cannot be told apart from another, so it is not listed.
  receive({ type: 'activity', activity_type: 'subagent_start', id: 'f', name: 'ghost', task: 'x', ts: 5 })

  const runs = chat.subagentRuns(root)
  assert.deepEqual(runs.map(run => [run.name, run.state]), [['explorer', 'running'], ['explorer', 'done'], ['writer', 'running']])
  assert.equal(runs[1].usage.cached, 120)
  assert.deepEqual(runs[0].tools.map(item => item.tool), ['grep'])

  chat.selectSubagent(root, first)
  await new Promise(resolve => setTimeout(resolve, 0))
  const view = chat.subagentView(root, first)
  assert.equal(view.canReceive, true)
  assert.deepEqual(view.messages.map(row => row.role), ['user', 'assistant', 'context', 'user', 'assistant'])
  assert.equal(view.messages[2].kind, 'inherited')
  assert.equal(view.messages[2].by, 'Inherited from the parent Creature')

  assert.equal(await chat.sendToSubagent(root, first, '  Keep going  '), true)
  const sent = requests.find(request => request.startsWith('POST') && request.endsWith('/subagents/explorer/send'))
  assert.ok(sent)

  // The footer of a finished run shows its cache hit from the tokens its parent recorded.
  chat.selectSubagent(root, second)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(chat.subagentView(root, second).stats.cacheHit, 40)
})

test('shows a sub-agent tool result like the main agent’s, without the tag its model reads', async t => {
  const job = 'agent_explorer_1a2b3c4d'
  const { chat, root } = fixtureChat(t, url => {
    if (url.includes('/subagents/conversation')) return {
      name: 'explorer', job_id: job, run: 0, live: true, interactive: false, can_receive: false,
      messages: [
        { role: 'user', content: 'Read the manifest' },
        { role: 'assistant', content: '', tool_calls: [
          { id: 'call_read', function: { name: 'read', arguments: '{"path":"web/package.json"}' } },
          { id: 'call_write', function: { name: 'write', arguments: '{"path":"out.txt","content":"x"}' } },
        ] },
        { role: 'tool', name: 'read', tool_call_id: 'call_read', content: '[read]\n     1→{\n     2→  "name": "x"\n' },
        { role: 'tool', name: 'write', tool_call_id: 'call_write', content: '[write] Error: Permission denied' },
      ],
      meta: { inherited_message_count: 0 },
    }
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  chat.selectSubagent(root, job)
  await new Promise(resolve => setTimeout(resolve, 0))
  const rows = chat.subagentView(root, job).messages.filter(row => row.role === 'tool')
  assert.deepEqual(rows.map(row => [row.by, row.state, row.content]), [
    ['read', 'done', '     1→{\n     2→  "name": "x"\n'],
    ['write', 'failed', 'Permission denied'],
  ])
  assert.deepEqual(presentTool(rows[0]).preview.lines.map(line => line.number), [1, 2])

  // "View in trajectory" looks the record up by the row's job id, in the trajectory of the run it belongs to.
  const view = chat.subagentView(root, job)
  const { records } = projectTrajectory(createTrajectory({ value: { graph_id: 'team', channels: [], creatures: [] } })
    .forSubagent(root, job, view.raw, 'done').events)
  assert.deepEqual(rows.map(row => {
    const record = records.find(item => item.id === `tool:${row.jobId}`)
    return [record.state, record.detail.output || record.detail.error]
  }), [['done', '     1→{\n     2→  "name": "x"\n'], ['failed', 'Permission denied']])
})

test('reads a sub-agent conversation again when its run moved on while another tab was open', async t => {
  const job = 'agent_explorer_1a2b3c4d'
  const working = [
    { role: 'user', content: 'Find usages' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'grep', arguments: '{"pattern":"x"}' } }] },
    { role: 'tool', name: 'grep', tool_call_id: 'c1', content: '[grep]\n3 matches' },
  ]
  const answers = [
    { name: 'explorer', job_id: job, messages: working, meta: { inherited_message_count: 0 } },
    { name: 'explorer', job_id: job, messages: [...working, { role: 'assistant', content: 'Found 3' }], meta: { inherited_message_count: 0 } },
  ]
  let reads = 0
  const { chat, receive, root } = fixtureChat(t, url => {
    if (url.includes('/subagents/conversation')) return answers[Math.min(reads++, 1)]
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  const roles = () => chat.subagentView(root, job).messages.map(row => row.role)
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  receive({ type: 'activity', activity_type: 'subagent_start', id: 'a', name: 'explorer', job_id: job, task: 'Find usages', ts: 1 })
  chat.selectSubagent(root, job)
  await settle()
  assert.equal(reads, 1)
  assert.deepEqual(roles(), ['user', 'tool'])

  // The run answers while the main tab is open, so no frame refreshes the view on its own.
  chat.selectSubagent(root, null)
  receive({ type: 'activity', activity_type: 'subagent_token_usage', id: 'b', job_id: job, ts: 2 })
  receive({ type: 'activity', activity_type: 'subagent_done', id: 'c', job_id: job, result: 'Found 3', ts: 3 })
  await settle()
  assert.equal(reads, 1)

  chat.selectSubagent(root, job)
  await settle()
  assert.equal(reads, 2)
  assert.deepEqual(roles(), ['user', 'tool', 'assistant'])

  // Nothing moved on, so the view is left as the reader left it.
  chat.selectSubagent(root, job)
  await settle()
  assert.equal(reads, 2)
})

test('does not drop a sub-agent refresh that arrives while its conversation is being read', async t => {
  const job = 'agent_explorer_1a2b3c4d'
  let release
  const slow = new Promise(resolve => { release = resolve })
  let reads = 0
  const { chat, root } = fixtureChat(t, async url => {
    if (!url.includes('/subagents/conversation')) return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
    reads += 1
    if (reads === 1) await slow
    return { name: 'explorer', job_id: job, messages: [{ role: 'assistant', content: `read ${reads}` }], meta: { inherited_message_count: 0 } }
  })
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  chat.selectSubagent(root, job)
  await settle()
  chat.selectSubagent(root, job)
  release()
  await settle()
  await settle()
  assert.equal(reads, 2)
  assert.equal(chat.subagentView(root, job).messages[0].content, 'read 2')
})

test('Root failures persist across live and historical frames until another turn starts', async t => {
  const sockets = []
  const events = []
  const originalWindow = globalThis.window
  const originalWebSocket = globalThis.WebSocket
  globalThis.window = { location: { host: 'localhost:8010', protocol: 'http:' } }
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      sockets.push(this)
    }
    close() {}
  }
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
    globalThis.WebSocket = originalWebSocket
  })
  let turn = false
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('/turn-state')
    ? { processing: turn, prompts: [] }
    : { events, messages: [], history_page: { stream: 'events', history_id: 'fixture' } }))

  const root = creatureKey('root_1')
  const graph = {
    value: {
      graph_id: 'team', channels: [],
      creatures: [{ creature_id: 'worker_1', name: 'worker' }, { creature_id: 'root_1', name: 'root' }],
    },
  }
  const chat = createChat(graph)
  t.after(chat.close)
  const socket = sockets.find(item => item.url.endsWith('/worker_1/chat'))
  const receive = frame => socket.onmessage({ data: JSON.stringify({ source: 'root', ...frame }) })
  const failure = { error_type: 'ResponsesWSError', error: 'server_is_overloaded', turn_index: 1, ts: 2 }
  receive({ type: 'processing_start', turn_index: 1, ts: 1 })
  assert.equal(chat.forNode(root).processing, true)
  receive({ type: 'activity', activity_type: 'processing_error', ...failure })
  receive({ type: 'idle', ts: 3 })
  assert.equal(chat.forNode(root).failed, true)
  assert.equal(chat.forNode(root).processing, false)
  assert.deepEqual(chat.forNode(creatureKey('worker_1')).messages, [])

  events.push({ type: 'processing_error', event_id: 25, ...failure })
  await chat.loadHistory(root)
  assert.equal(chat.forNode(root).messages.length, 1)
  assert.equal(chat.forNode(root).messages[0].content, 'server_is_overloaded')

  const reopened = createChat(graph)
  t.after(reopened.close)
  await reopened.loadHistory(root)
  assert.equal(reopened.forNode(root).failed, true)
  assert.equal(reopened.forNode(root).messages.length, 1)

  receive({ type: 'processing_start', turn_index: 2, ts: 4 })
  turn = true
  await chat.loadHistory(root)
  assert.equal(chat.forNode(root).failed, false)
  assert.equal(chat.forNode(root).processing, true)
})

test('answers an ask_user prompt once and waits for KT to accept it', async t => {
  const { chat, receive, root, socket } = fixtureChat(t)
  socket.onopen()
  receive({
    type: 'widget', event_id: 'ask_1', interactive: true, surface: 'chat', ts: 1,
    payload: { renderer: 'kt.ask_text', spec: { prompt: 'What colour?', placeholder: 'Any colour' } },
  })
  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => [row.role, row.kind, row.state]), [['prompt', 'ask_text', 'pending']])
  assert.equal(rows[0].spec.prompt, 'What colour?')
  assert.equal(chat.replyToPrompt(root, 'ask_1', 'submit', { text: 'blue' }), true)
  const frame = socket.sent.at(-1)
  assert.deepEqual({ ...frame, ts: 0 }, { type: 'ui_reply', target: 'root', event_id: 'ask_1', action_id: 'submit', values: { text: 'blue' }, ts: 0 })
  assert.equal(rows[0].state, 'sending')
  assert.equal(rows[0].reply, null)
  // The first reply wins, and an unknown prompt has nothing to answer.
  assert.equal(chat.replyToPrompt(root, 'ask_1', 'submit', { text: 'red' }), false)
  assert.equal(chat.replyToPrompt(root, 'missing', 'submit', {}), false)
  assert.equal(socket.sent.length, 2)
  receive({ type: 'widget_close', event_id: 'ask_1', payload: { reason: 'replied', action_id: 'submit' } })
  receive({ type: 'ui_reply_ack', event_id: 'ask_1', status: 'accepted' })
  assert.equal(rows[0].state, 'replied')
  assert.deepEqual(rows[0].reply, { actionId: 'submit', values: { text: 'blue' } })
})

test('ends a waiting prompt on its close notice', async t => {
  const { chat, receive, root } = fixtureChat(t)
  for (const id of ['a', 'b', 'c', 'd']) {
    receive({ type: 'widget', event_id: id, interactive: true, payload: { renderer: 'kt.ask_text', spec: { prompt: 'Q' } } })
  }
  receive({ type: 'widget_close', event_id: 'a' })
  receive({ type: 'ui_supersede', event_id: 'b' })
  receive({ type: 'widget_close', event_id: 'c', payload: { reason: 'timeout' } })
  receive({ type: 'ui_reply_ack', event_id: 'd', status: 'accepted' })
  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => row.state), ['closed', 'superseded', 'timeout', 'replied'])
  // A late acknowledgement leaves a resolved prompt alone.
  receive({ type: 'ui_reply_ack', event_id: 'a', status: 'accepted' })
  assert.equal(rows[0].state, 'closed')
})

test('shows cards and keeps a replayed prompt from reopening', async t => {
  const { chat, receive, root, socket } = fixtureChat(t, () => ({
    events: [
      { type: 'widget', widget_id: 'card_1', renderer: 'kt.card', spec: { title: 'Pick' }, interactive: true, ts: 1 },
      { type: 'widget', widget_id: 'card_2', renderer: 'kt.card', spec: { title: 'Done' }, interactive: false, ts: 2 },
    ],
    messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  }))
  socket.onopen()
  await chat.loadHistory(root)
  const rows = chat.forNode(root).messages
  assert.deepEqual(rows.map(row => [row.eventId, row.state]), [['card_1', 'closed'], ['card_2', 'shown']])
  receive({ type: 'widget', event_id: 'card_1', interactive: true, payload: { renderer: 'kt.card', spec: { title: 'Pick', actions: [{ id: 'yes' }] } } })
  receive({ type: 'widget', event_id: 'card_2', interactive: false, payload: { renderer: 'kt.card', spec: { title: 'Done' } } })
  assert.deepEqual(rows.map(row => [row.eventId, row.state]), [['card_1', 'pending'], ['card_2', 'shown']])
  // An update replaces the spec and keeps the card waiting.
  receive({ type: 'widget', event_id: 'card_1', update_target: 'card_1', payload: { spec: { title: 'Pick again' } } })
  assert.equal(rows[0].spec.title, 'Pick again')
  assert.equal(rows[0].state, 'pending')
  assert.equal(chat.replyToPrompt(root, 'card_1', 'yes', {}), true)
  receive({ type: 'ui_reply_ack', event_id: 'card_1', status: 'accepted' })
  assert.equal(rows[0].state, 'replied')
})

test('edits and withdraws waiting messages and only injects an explicitly steered message', async t => {
  let revision = 0
  const messages = []
  const operations = []
  const { chat, receive, root, socket, worker } = fixtureChat(t, (url, options) => {
    if (!url.includes('/message-queue')) {
      return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
    }
    if (url.includes('/worker_1/')) return { instance: 'other', revision: 0, messages: [] }
    const id = url.split('/message-queue/')[1]?.split('/')[0]
    if (options.method && options.method !== 'GET') operations.push([options.method, id])
    if (options.method === 'POST' && !id) {
      const body = JSON.parse(options.body)
      messages.push({ id: body.id, text: body.content, status: 'queued', image_count: 0 })
      revision++
    } else if (options.method === 'PATCH') {
      messages.find(message => message.id === id).text = JSON.parse(options.body).text
      revision++
    } else if (options.method === 'DELETE') {
      messages.splice(messages.findIndex(message => message.id === id), 1)
      revision++
    } else if (url.endsWith('/steer')) {
      messages.find(message => message.id === id).status = 'sending'
      revision++
    }
    return { instance: 'queue', revision, messages }
  })
  socket.onopen()
  receive({ type: 'processing_start', turn_index: 2, branch_id: 1, ts: 1 })
  assert.equal(await chat.send(root, 'also check the tests'), true)
  assert.equal(await chat.send(root, 'remove this'), true)
  assert.equal(await chat.send(root, 'use this now'), true)
  const state = chat.forNode(root)
  const [first, second, third] = state.messageQueue.messages
  assert.deepEqual(chat.forNode(worker).messageQueue.messages, [])
  assert.deepEqual(state.messages, [])
  assert.deepEqual(socket.sent, [clientHello])
  assert.equal(await chat.changeMessageQueue(root, first.id, 'edit', 'check integration tests'), true)
  assert.equal(await chat.changeMessageQueue(root, second.id, 'withdraw'), true)
  assert.equal(await chat.changeMessageQueue(root, third.id, 'steer'), true)
  assert.deepEqual(operations.slice(-3), [['PATCH', first.id], ['DELETE', second.id], ['POST', third.id]])
  assert.deepEqual(state.messageQueue.messages.map(row => [row.text, row.status]), [
    ['check integration tests', 'queued'], ['use this now', 'sending'],
  ])
  receive({ type: 'activity', activity_type: 'user_input_injected', content: third.text, pending_id: third.id, turn_index: 2, branch_id: 1, ts: 3 })
  assert.deepEqual(state.messageQueue.messages.map(row => row.id), [first.id])
  receive({ type: 'user_input', content: 'check integration tests', pending_id: first.id, turn_index: 3, branch_id: 1, ts: 4 })
  assert.deepEqual(state.messageQueue.messages, [])
  assert.deepEqual(state.messages.map(row => [row.content, row.turn]), [
    ['use this now', '2:1'], ['check integration tests', '3:1'],
  ])
})

test('reuses the submission ID after a lost response and ignores an older queue snapshot', async t => {
  let resolveStale
  const stale = new Promise(resolve => { resolveStale = resolve })
  const submissions = []
  const { chat, root, socket } = fixtureChat(t, (url, options) => {
    if (!url.includes('/message-queue')) {
      return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
    }
    if (url.includes('/worker_1/')) return { instance: 'other', revision: 0, messages: [] }
    if (options.method !== 'POST') return stale
    submissions.push(JSON.parse(options.body))
    if (submissions.length === 1) throw new TypeError('Connection dropped after submission')
    const { id, content } = submissions[0]
    return { instance: 'queue', revision: 1, messages: [{ id, text: content, image_count: 0, status: 'queued' }] }
  })
  socket.onopen()
  const state = chat.forNode(root)
  state.draft = 'Keep this draft until acknowledged'
  assert.equal(await chat.send(root, state.draft), false)
  assert.match(state.error, /Connection dropped/)
  assert.equal(state.draft, submissions[0].content)
  assert.equal(await chat.send(root, state.draft), true)
  assert.deepEqual(submissions[1], submissions[0])

  resolveStale({ instance: 'queue', revision: 0, messages: [] })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(state.messageQueue.messages.map(message => message.id), [submissions[0].id])
})

test('restores a waiting prompt, the running turn and orphaned tool rows after a reload', async t => {
  const { chat, receive, root, socket } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) {
      return { processing: true, prompts: [{ event_id: 'ask_1', renderer: 'kt.ask_text', spec: { prompt: 'What colour?' }, surface: 'chat' }] }
    }
    if (url.endsWith('/jobs')) return [{ job_id: 'ask_user_1', job_type: 'tool', type_name: 'ask_user', state: 'running' }]
    return {
      events: [
        { type: 'tool_call', call_id: 'ask_user_0', name: 'ask_user', args: { question: 'Old?' }, ts: 1 },
        { type: 'widget', widget_id: 'ask_0', renderer: 'kt.ask_text', spec: { prompt: 'Old?' }, interactive: true, ts: 1 },
        { type: 'widget_close', widget_id: 'ask_0', reason: 'superseded', ts: 1.5 },
        { type: 'tool_call', call_id: 'ask_user_1', name: 'ask_user', args: { question: 'What colour?' }, ts: 2 },
        { type: 'widget', widget_id: 'ask_1', renderer: 'kt.ask_text', spec: { prompt: 'What colour?' }, interactive: true, ts: 2 },
      ],
      messages: [], history_page: { stream: 'events', history_id: 'fixture' },
    }
  })
  socket.onopen()
  await chat.loadHistory(root)
  const state = chat.forNode(root)
  // The first call died with the backend; the second is the one the backend still waits on.
  assert.deepEqual(state.messages.map(row => [row.id, row.state]), [
    ['tool:ask_user_0', 'interrupted'], ['prompt:ask_0', 'superseded'], ['tool:ask_user_1', 'running'], ['prompt:ask_1', 'pending'],
  ])
  assert.equal(state.processing, true)
  assert.equal(chat.replyToPrompt(root, 'ask_1', 'submit', { text: 'blue' }), true)
  assert.equal(socket.sent.at(-1).event_id, 'ask_1')
  // A same-connection refresh leaves an in-flight reply alone; a reconnect lets the user retry if KT is still waiting.
  await chat.loadHistory(root)
  assert.equal(state.messages.at(-1).state, 'sending')
  socket.onopen()
  await chat.loadHistory(root)
  assert.equal(state.messages.at(-1).state, 'pending')
  assert.equal(chat.replyToPrompt(root, 'ask_1', 'submit', { text: 'blue' }), true)
  receive({ type: 'ui_reply_ack', event_id: 'ask_1', status: 'accepted' })
  await chat.loadHistory(root)
  assert.equal(state.messages.at(-1).state, 'replied')
})

test('settles prompts from the notices the session log keeps', async t => {
  const { chat, root } = fixtureChat(t, () => ({
    events: [
      { type: 'widget', widget_id: 'ask_1', renderer: 'kt.ask_text', spec: { prompt: 'One?' }, interactive: true, ts: 1 },
      { type: 'widget_close', widget_id: 'ask_1', reason: 'replied', action_id: 'submit', ts: 2 },
      { type: 'widget', widget_id: 'card_1', renderer: 'kt.card', spec: { title: 'Pick', actions: [{ id: 'yes' }] }, interactive: true, ts: 3 },
      { type: 'widget_close', widget_id: 'card_1', reason: 'replied', action_id: 'yes', ts: 4 },
      { type: 'widget', widget_id: 'ask_2', renderer: 'kt.ask_text', spec: { prompt: 'Two?' }, interactive: true, ts: 5 },
      { type: 'widget', widget_id: 'ask_3', renderer: 'kt.ask_text', spec: { prompt: 'Three?' }, interactive: true, ts: 6 },
      { type: 'ui_supersede', ui_event_id: 'ask_3', ts: 7 },
    ],
    messages: [], history_page: { stream: 'events', history_id: 'fixture' },
  }))
  await chat.loadHistory(root)
  assert.deepEqual(chat.forNode(root).messages.map(row => [row.eventId, row.state, row.reply?.actionId]), [
    ['ask_1', 'replied', 'submit'], ['card_1', 'replied', 'yes'], ['ask_2', 'closed', undefined], ['ask_3', 'superseded', undefined],
  ])
})

test('closes a waiting prompt the backend no longer waits for, unless a newer frame says otherwise', async t => {
  let release
  let asked = false
  const gate = new Promise(resolve => { release = resolve })
  const { chat, receive, root, socket } = fixtureChat(t, async url => {
    if (url.includes('/turn-state')) {
      asked = true
      await gate
      return { processing: false, prompts: [] }
    }
    if (url.endsWith('/jobs')) return []
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  socket.onopen()
  for (const [eventId, prompt] of [['ask_1', 'Gone?'], ['ask_2', 'Newer?']]) {
    receive({ type: 'widget', event_id: eventId, interactive: true, payload: { renderer: 'kt.ask_text', spec: { prompt } } })
  }
  const loading = chat.loadHistory(root)
  while (!asked) await new Promise(resolve => setTimeout(resolve, 0))
  receive({ type: 'widget_close', event_id: 'ask_2', payload: { reason: 'timeout' } })
  release()
  await loading
  assert.deepEqual(chat.forNode(root).messages.map(row => [row.eventId, row.state]), [['ask_1', 'closed'], ['ask_2', 'timeout']])
})

test('routes approval and multi-selection to their Creature and renders the winning reply', async t => {
  const { chat, receive, root, worker, socket } = fixtureChat(t)
  socket.onopen()
  const approval = { type: 'widget', event_id: 'approval', surface: 'modal', interactive: true,
    payload: { renderer: 'kt.confirm', spec: { prompt: 'Allow read?', options: [{ id: 'allow_once' }, { id: 'deny' }] } } }
  receive(approval)
  receive({ type: 'widget', source: 'worker', event_id: 'pick', interactive: true,
    payload: { renderer: 'kt.selection', spec: { multi: true, options: [{ id: 'a' }, { id: 'b' }] } } })
  assert.equal(chat.forNode(root).messages[0].kind, 'confirm')
  assert.equal(chat.replyToPrompt(worker, 'pick', 'submit', { selected: ['a', 'b'] }), true)
  assert.equal(socket.sent.at(-1).target, 'worker')
  assert.deepEqual(socket.sent.at(-1).values, { selected: ['a', 'b'] })
  assert.equal(chat.replyToPrompt(root, 'approval', 'allow_once'), true)
  receive({ type: 'widget_close', event_id: 'approval', payload: { reason: 'replied', action_id: 'deny' } })
  receive({ type: 'ui_reply_ack', event_id: 'approval', status: 'unknown' })
  receive(approval)
  assert.deepEqual(chat.forNode(root).messages[0].reply, { actionId: 'deny', values: {} })
  assert.equal(chat.forNode(root).messages[0].state, 'replied')
  assert.equal(chat.forNode(worker).messages[0].state, 'sending')
})

test('recovers a waiting app across older pages without pulling unrelated rows into the current view', async t => {
  let waiting = [{ event_id: 'planner', title: 'Planner' }]
  const requested = []
  const { chat, root, receive } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) return { processing: false, prompts: [], awaiting_widgets: waiting }
    if (!url.includes('/history')) return []
    const before = new URL(url, 'http://localhost').searchParams.get('before')
    requested.push(before)
    const events = before === 'open' ? [
      { type: 'widget', widget_id: 'planner', renderer: 'kt.app', ts: 1, title: 'Planner', spec: { html: 'old' } },
      { type: 'widget_state', widget_id: 'planner', ts: 2, state: { n: 1 } },
    ] : before === 'patch' ? [
      { type: 'text_chunk', turn_index: 1, content: 'an earlier line', ts: 3 },
      { type: 'widget', widget_id: 'other', renderer: 'kt.app', ts: 4, spec: { html: 'other' } },
      { type: 'widget_update', widget_id: 'planner', ts: 5, patch: { spec: { html: 'new' } } },
    ] : [
      { type: 'widget_state', widget_id: 'planner', ts: 6, state: { n: 9 } },
      ...Array.from({ length: 21 }, (_, i) => ({ type: 'text_chunk', turn_index: i + 10, content: 'recent', ts: 10 + i })),
    ]
    return { events, history_page: {
      stream: 'events', history_id: 'log', has_older: before !== 'open', before: before ? 'open' : 'patch',
    } }
  })
  await chat.loadHistory(root)
  const state = chat.forNode(root)
  assert.deepEqual(requested, [null, 'patch', 'open'])
  assert.equal(state.history.before, 'patch')
  assert.equal(state.messages.length, 22)
  const first = state.messages[0]
  assert.equal(first.eventId, 'planner')
  assert.equal(first.spec.html, 'new')
  assert.deepEqual(first.state, { n: 9 })
  assert.equal(first.awaiting, true)
  receive({ type: 'widget_state', event_id: 'planner', ts: 40, state: { n: 11 } })
  await chat.loadHistory(root, undefined, true)
  await chat.loadHistory(root, undefined, true)
  assert.equal(state.messages.filter(row => row.eventId === 'planner').length, 1)
  assert.equal(state.messages[0], first)
  assert.equal(first.state.n, 11)
  assert.equal(first.awaiting, true)
  assert.ok(state.messages.some(row => row.content === 'an earlier line'))
  waiting = []
  await chat.loadHistory(root)
  assert.equal(first.awaiting, false)
  assert.equal(first.closed, false)
})

test('live waits, patches and closure win over an in-flight snapshot, including before an open arrives', async t => {
  let resolveSnapshot
  const { chat, root, receive } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) return new Promise(resolve => { resolveSnapshot = resolve })
    if (url.endsWith('/jobs')) return []
    return { events: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  const loading = chat.loadHistory(root)
  while (!resolveSnapshot) await new Promise(resolve => setTimeout(resolve, 0))
  receive({ type: 'widget_state', event_id: 'w', state: { n: 4 }, ts: 2 })
  receive({ type: 'widget', update_target: 'w', payload: { awaiting: true }, ts: 3 })
  receive({ type: 'widget', event_id: 'w', payload: { renderer: 'kt.ui', spec: { title: 'Hello' } }, ts: 1 })
  receive({ type: 'widget', event_id: 'closed', payload: { renderer: 'kt.app', awaiting: true }, ts: 1 })
  receive({ type: 'widget_close', event_id: 'closed', ts: 4 })
  resolveSnapshot({ processing: false, prompts: [], awaiting_widgets: [{ event_id: 'closed' }] })
  await loading
  const state = chat.forNode(root)
  assert.deepEqual([...state.waitingWidgets.keys()], ['w'])
  assert.equal(state.messages[0].awaiting, true)
  assert.deepEqual(state.messages[0].state, { n: 4 })
  assert.equal(state.messages[1].closed, true)
  receive({ type: 'widget', update_target: 'w', payload: { awaiting: false }, ts: 5 })
  assert.equal(state.waitingWidgets.size, 0)
})

test('a live widget keeps its wait if an older Workbench adapter has no wait snapshots', async t => {
  const { chat, root, receive } = fixtureChat(t)
  receive({ type: 'widget', event_id: 'w', payload: { renderer: 'kt.app', title: 'Plan' } })
  receive({ type: 'widget', update_target: 'w', payload: { awaiting: true } })
  await chat.loadHistory(root)
  assert.equal(chat.forNode(root).waitingWidgets.get('w'), 'Plan')
  assert.equal(chat.forNode(root).messages[0].awaiting, true)
})

test('joins widget opens, patches and closes across history pages', async t => {
  const { chat, root } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) return { processing: false, prompts: [] }
    if (url.endsWith('/jobs')) return []
    const older = url.includes('before=')
    const events = older
      ? [{ type: 'widget', widget_id: 'approval', renderer: 'kt.confirm', interactive: true, ts: 1, spec: { prompt: 'Initial' } }]
      : [{ type: 'widget_update', widget_id: 'approval', patch: { spec: { prompt: 'Updated' } }, ts: 2 },
        { type: 'widget_close', widget_id: 'approval', reason: 'replied', action_id: 'deny', ts: 3 }]
    return { events, messages: [], history_page: { stream: 'events', history_id: 'fixture', has_older: !older, before: 'earlier' } }
  })
  await chat.loadHistory(root)
  const [row] = chat.forNode(root).messages
  assert.equal(row.spec.prompt, 'Updated')
  assert.equal(row.state, 'replied')
  assert.equal(row.reply.actionId, 'deny')
})

test('updates progress in place and shows live toasts only once per Creature', async t => {
  const { chat, receive, root, worker } = fixtureChat(t, url => url.includes('/turn-state')
    ? { processing: false, prompts: [] }
    : url.endsWith('/jobs') ? [] : {
      events: [{ type: 'widget', widget_id: 'old', renderer: 'kt.notification', surface: 'toast', spec: { text: 'Old' }, ts: 1 }],
      messages: [], history_page: { stream: 'events', history_id: 'fixture' },
    })
  await chat.loadHistory(root)
  const progress = { type: 'widget', event_id: 'bar', surface: 'status', ts: 2,
    payload: { renderer: 'kt.progress', spec: { label: 'Working', indeterminate: true } } }
  receive(progress)
  receive({ type: 'widget', event_id: 'bar', update_target: 'bar', ts: 3,
    payload: { spec: { label: 'Working', value: 5, max: 10 } } })
  receive(progress)
  const entries = chat.forNode(root).messages.filter(row => row.eventId === 'bar')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].spec.value, 5)

  const notification = { type: 'widget', event_id: 'note', surface: 'toast', ts: 4,
    payload: { renderer: 'kt.notification', spec: { title: 'Done', text: 'All set' } } }
  receive({ ...notification, event_id: 'replayed', replay: true })
  receive(notification)
  receive(notification)
  receive({ ...notification, source: 'worker', interactive: true,
    payload: { renderer: 'kt.notification', spec: { action: { id: 'apply', label: 'Apply' } } } })
  assert.deepEqual(chat.toasts.map(item => item.name), ['root', 'worker'])
  assert.equal(chat.forNode(worker).messages.at(-1).state, 'pending')
  chat.dismissToast(chat.toasts[0].id)
  receive(notification)
  assert.deepEqual(chat.toasts.map(item => item.name), ['worker'])
})

test('keeps ordered assistant image occurrences across live delivery and paged history', async t => {
  const url = '/api/sessions/example/artifacts/same.png'
  const turn = { turn_index: 3, branch_id: 1 }
  const history = [
    { type: 'text', content: 'Before', ts: 1 },
    { type: 'assistant_image', url, source_name: 'First', ts: 2 },
    { type: 'text', content: 'Between', ts: 3 },
    { type: 'assistant_image', url, source_name: 'Second', ts: 4 },
    { type: 'text', content: 'After', ts: 5 },
  ].map((event, index) => ({ ...event, ...turn, _history_key: `event:${index}` }))
  const { chat, receive, root } = fixtureChat(t, path => {
    if (path.includes('/turn-state')) return { processing: false, prompts: [] }
    if (path.endsWith('/jobs')) return []
    const older = path.includes('before=')
    return { events: older ? history.slice(0, 2) : history.slice(2), messages: [],
      history_page: { stream: 'events', history_id: 'fixture', has_older: !older, before: 'earlier' } }
  })
  for (const frame of history) {
    const live = { ...frame, type: frame.type === 'assistant_image' ? 'image' : frame.type, ts: frame.ts + 0.01 }
    delete live._history_key
    receive(live)
    if (live.type === 'image') receive(live)
  }
  const contents = () => chat.forNode(root).messages.map(row => row.images?.[0]?.name || row.content)
  assert.deepEqual(contents(), ['Before', 'First', 'Between', 'Second', 'After'])
  await chat.loadHistory(root)
  await chat.loadHistory(root)
  assert.deepEqual(contents(), ['Before', 'First', 'Between', 'Second', 'After'])
})

test('restores image-only snapshots and loads the full payload of a truncated image event', async t => {
  const image = { type: 'image_url', image_url: { url: 'data:image/gif;base64,R0lGODlh' }, meta: { source_name: 'Animation' } }
  const { chat, root, worker } = fixtureChat(t, path => {
    if (path.includes('/turn-state')) return { processing: false, prompts: [] }
    if (path.endsWith('/jobs')) return []
    if (path.includes('/detail?')) return { record: { type: 'assistant_image', url: image.image_url.url, ts: 1 } }
    if (path.includes('worker_1')) return { events: [], messages: [{ role: 'assistant', content: [image], _history_key: 'snap:1' }],
      history_page: { stream: 'snapshot', history_id: 'fixture' } }
    return { events: [{ type: 'assistant_image', url: 'data:image/gif;base64,R0l…', ts: 1,
      _history_key: 'event:1', _history_detail: 'image-detail' }], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  await chat.loadHistory(worker)
  assert.equal(chat.forNode(worker).messages[0].images[0].name, 'Animation')
  await chat.loadHistory(root)
  const [row] = chat.forNode(root).messages
  assert.equal(row.detail, 'image-detail')
  await chat.loadDetail(root, row)
  assert.equal(row.images[0].url, image.image_url.url)
  assert.equal(row.detail, null)
})

test('leaves a job that started while the job list was being read alone', async t => {
  const job = 'agent_explorer_1a2b3c4d'
  let release
  let asked = false
  const gate = new Promise(resolve => { release = resolve })
  const { chat, receive, root, socket } = fixtureChat(t, async url => {
    if (url.includes('/turn-state')) return { processing: true, prompts: [] }
    if (url.endsWith('/jobs')) {
      asked = true
      await gate
      return [{ job_id: 'bash_old', job_type: 'tool', type_name: 'bash', state: 'running' }]
    }
    return {
      events: [{ type: 'tool_call', call_id: 'bash_old', name: 'bash', args: { command: 'sleep 60' }, ts: 1 }],
      messages: [], history_page: { stream: 'events', history_id: 'fixture' },
    }
  })
  socket.onopen()
  const loading = chat.loadHistory(root)
  while (!asked) await new Promise(resolve => setTimeout(resolve, 0))
  // The list was read before these started, so it says nothing about them.
  receive({ type: 'activity', activity_type: 'tool_start', id: 't1', name: 'bash', job_id: 'bash_new', ts: 2 })
  receive({ type: 'activity', activity_type: 'subagent_start', id: 's1', name: 'explorer', job_id: job, task: 'Find usages', ts: 3 })
  release()
  await loading
  const state = chat.forNode(root)
  assert.deepEqual(state.messages.map(row => [row.id, row.state]), [
    ['tool:bash_old', 'running'], ['tool:bash_new', 'running'], [`subagent:${job}:start`, 'running'],
  ])
  assert.deepEqual(chat.subagentRuns(root).map(run => run.state), ['running'])

  // A list read after they started settles the one the runtime no longer reports.
  await chat.loadHistory(root)
  assert.deepEqual(state.messages.map(row => [row.id, row.state]), [
    ['tool:bash_old', 'running'], ['tool:bash_new', 'interrupted'], [`subagent:${job}:start`, 'interrupted'],
  ])
  assert.deepEqual(chat.subagentRuns(root).map(run => run.state), ['interrupted'])
})

test('sends to a sub-agent once across views and follows a continued thread only for the reader on it', async t => {
  const first = 'agent_explorer_1a2b3c4d'
  const second = 'agent_explorer_5e6f7a8b'
  const continued = 'agent_explorer_9c0d1e2f'
  const waiting = []
  const posts = []
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  const { chat, root } = fixtureChat(t, async (url, options) => {
    if (url.includes('/subagents/explorer/send')) {
      posts.push(JSON.parse(options.body))
      await new Promise(resolve => waiting.push(resolve))
      return { status: 'sent', name: 'explorer', job_id: continued }
    }
    if (url.includes('/subagents/conversation')) {
      const jobId = new URL(url, 'http://localhost').searchParams.get('job_id')
      return { name: 'explorer', job_id: jobId, messages: [{ role: 'user', content: `task for ${jobId}` }], meta: { inherited_message_count: 0 } }
    }
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  const releaseNext = async () => { waiting.shift()(); await settle() }

  chat.selectSubagent(root, first)
  await settle()
  const sending = chat.sendToSubagent(root, first, '  Keep going  ')
  await settle()
  assert.equal(chat.subagentView(root, first).submitting, true)
  // Another view of the same run cannot send the draft that is still on its way.
  assert.equal(await chat.sendToSubagent(root, first, 'Keep going'), false)
  assert.deepEqual(posts, [{ content: 'Keep going', job_id: first }])
  await releaseNext()
  assert.equal(await sending, true)
  assert.equal(chat.forNode(root).selectedSubagent, continued)
  assert.equal(chat.subagentView(root, first).submitting, false)
  assert.deepEqual(chat.subagentView(root, continued).messages.map(row => row.content), ['task for agent_explorer_9c0d1e2f'])

  // A reader who moved to another thread while the message was on its way stays where they went.
  chat.selectSubagent(root, first)
  await settle()
  const again = chat.sendToSubagent(root, first, 'One more')
  await settle()
  chat.selectSubagent(root, second)
  await releaseNext()
  assert.equal(await again, true)
  assert.equal(chat.forNode(root).selectedSubagent, second)
  assert.equal(posts.length, 2)
})

test('keeps a turn that started while the interrupt was on its way running', async t => {
  let release
  let interrupts = 0
  const gate = new Promise(resolve => { release = resolve })
  const { chat, receive, root, socket } = fixtureChat(t, async url => {
    if (url.endsWith('/interrupt')) {
      if (interrupts++ === 0) await gate
      return { status: 'interrupted' }
    }
    return { events: [], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  socket.onopen()
  receive({ type: 'processing_start', turn_index: 1, branch_id: 1, ts: 1 })
  const stopping = chat.interrupt(root)
  receive({ type: 'processing_start', turn_index: 2, branch_id: 1, ts: 2 })
  release()
  await stopping
  const state = chat.forNode(root)
  assert.equal(state.processing, true)
  assert.equal(state.streamingId, '2:1')

  // An answer that no turn has overtaken still ends the turn it stopped.
  receive({ type: 'processing_end', ts: 3 })
  receive({ type: 'processing_start', turn_index: 3, branch_id: 1, ts: 4 })
  await chat.interrupt(root)
  assert.equal(state.processing, false)
  assert.equal(state.error, '')
})

test('keeps structured results, canvas previews and artifact links through a background completion and replay', async t => {
  const path = name => `/api/sessions/fixture/artifacts/${name}`
  const image = name => ({ type: 'image_url', image_url: { url: path(name) }, meta: { source_name: name } })
  const toolNames = ['image_gen', 'grok_image_gen', 'canvas_image', 'browser_screenshot', 'read', 'video_gen']
  const results = toolNames.map((name, index) => {
    const filename = name === 'video_gen' ? 'film.mp4' : `${name}.png`
    const parts = name === 'video_gen'
      ? [{ type: 'file', file: { mime: 'video/mp4', path: path(filename), name: filename } }]
      : [image(filename)]
    return {
      name, job_id: `job-${index}`, ts: 3 + index, turn_index: 1, branch_id: 1, output: `${name} completed`, result: parts,
      tool_metadata: { artifacts: [{ url: path(filename), relative_path: filename }], media: { pinned: name !== 'read' } },
      ...(name === 'canvas_image' ? { canvas_preview: { kind: 'image', content: path(filename) } } : {}),
    }
  })
  const { chat, receive, root } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) return { processing: false, prompts: [] }
    if (url.endsWith('/jobs')) return []
    return { events: results.map(({ result, ...frame }) => ({ ...frame, type: 'tool_result', call_id: frame.job_id,
      output: result, ...(frame.name === 'canvas_image' ? { tool_metadata: {} } : {}) })),
    messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  receive({ type: 'activity', activity_type: 'tool_start', name: 'image_gen', job_id: 'job-0', ts: 1, turn_index: 1 })
  receive({ type: 'activity', activity_type: 'task_promoted', job_id: 'job-0', ts: 2 })
  for (const frame of results) receive({ type: 'activity', activity_type: 'tool_done', ...frame })
  receive({ type: 'activity', activity_type: 'background_result', job_id: 'job-0', ts: 11 })
  const rows = chat.forNode(root).messages
  assert.equal(rows[0].content, 'image_gen completed')
  assert.ok(rows[0].delivered)
  await chat.loadHistory(root)
  assert.deepEqual(rows.map(row => [row.by, row.media.length]), toolNames.map(name => [name, 1]))
  assert.deepEqual(rows.at(-1).media, [{ kind: 'video', url: path('film.mp4'), name: 'film.mp4', download: true }])
})

test('hydrates missing media from history details and tool snapshots', async t => {
  const preview = { type: 'tool_result', call_id: 'canvas', name: 'canvas_image', ts: 1,
    output: 'Bounded preview', _history_detail: 'canvas-details' }
  const mediaUrl = '/api/sessions/fixture/artifacts/preview.png'
  const { chat, root, worker } = fixtureChat(t, url => {
    if (url.includes('/turn-state')) return { processing: false, prompts: [] }
    if (url.endsWith('/jobs')) return []
    if (url.includes('/detail?')) return { record: { ...preview, canvas_preview: { kind: 'image', content: mediaUrl } } }
    if (url.includes('worker_1')) return { events: [], messages: [{ role: 'tool', name: 'read', tool_call_id: 'read',
      content: [{ type: 'image_url', image_url: { url: mediaUrl } }], metadata: { media: { pinned: false } } }],
    history_page: { stream: 'snapshot', history_id: 'fixture' } }
    return { events: [preview], messages: [], history_page: { stream: 'events', history_id: 'fixture' } }
  })
  await chat.loadHistory(root)
  const [row] = chat.forNode(root).messages
  assert.equal(row.media.length, 0)
  await chat.loadDetail(root, row)
  assert.equal(row.media[0].url, mediaUrl)
  await chat.loadHistory(worker)
  assert.equal(chat.forNode(worker).messages[0].media[0].url, mediaUrl)
})

test('KT UI isolates inline state by Creature, turn and block during history replay', async t => {
  const { chat, root, worker, socket, receive } = fixtureChat(t)
  socket.onopen()
  assert.equal(socket.sent[0].renderers['kt.ui'], 1)
  receive({ type: 'text', source: 'worker', turn_index: 2, branch_id: 1, content: '<ui><text>test</text></ui>' })
  const { ui, messages } = chat.forNode(worker)
  const row = messages[0]
  const frame = { type: 'inline_ui_state', source: 'worker', ui_turn: 2, ui_branch: 1, block: '00112233.0', state: { n: 3 } }
  receive(frame)
  assert.equal(ui.stateFor(row, frame.block).n, 3)
  assert.equal(chat.forNode(root).ui.stateFor(row, frame.block), undefined)
  assert.equal(ui.stateFor(row, '00112233.1'), undefined)
  ui.setState(row, frame.block, { n: 5 })
  ui.setState(row, frame.block, { label: 'new' })
  ui.flushPending()
  assert.equal(socket.sent.length, 1)
  receive({ type: 'idle', source: 'worker' })
  ui.restore(frame, 10)
  assert.deepEqual(ui.stateFor(row, frame.block), { n: 5, label: 'new' })
  assert.deepEqual(socket.sent.at(-1), {
    type: 'inline_ui_state', target: 'worker', ui_turn: 2, ui_branch: 1, block: frame.block, state: { n: 5, label: 'new' },
  })
  const orphan = { turn: null }
  ui.setState(orphan, frame.block, { n: 12 })
  ui.flushPending()
  assert.equal(ui.stateFor(orphan, frame.block).n, 12)
  assert.equal(ui.stateFor({ turn: null }, frame.block), undefined)
  assert.equal(socket.sent.length, 2)
  assert.equal(await ui.say('  /clear  '), false)
})

test('automatic replies with reused KT turn IDs cannot overwrite a previous slider', async t => {
  const turn = { turn_index: 1, branch_id: 1 }
  const content = '<ui><state n={2}/><slider bind="n"/></ui>'
  const events = [
    { type: 'processing_start', ts: 1 }, { type: 'text_chunk', content, ts: 2 }, { type: 'processing_end', ts: 3 },
    { type: 'trigger_fired', ts: 4 }, { type: 'processing_start', ts: 5 },
    { type: 'text_chunk', content, ts: 6 }, { type: 'processing_end', ts: 7 },
  ].map((item, index) => ({ ...turn, ...item, _history_key: 'e' + index }))
  const { chat, receive, worker, socket } = noTurnChat(t, events)
  for (const event of events) {
    const live = event.type === 'trigger_fired' ? { ...event, type: 'activity', activity_type: event.type }
      : event.type === 'text_chunk' ? { ...event, type: 'text' } : event
    receive({ ...live, source: 'worker' })
  }
  const { messages, ui } = chat.forNode(worker)
  assert.deepEqual(messages.map(row => row.turn), ['1:1', null])
  receive({ type: 'inline_ui_state', source: 'worker', ui_turn: 1, ui_branch: 1, block: 'aa.0', state: { n: 7 } })
  ui.setState(messages[1], 'aa.0', { n: 4 })
  await chat.loadHistory(worker)
  assert.equal(messages.length, 2)
  assert.equal(ui.stateFor(messages[0], 'aa.0').n, 7)
  assert.equal(ui.stateFor(messages[1], 'aa.0').n, 4)
  assert.equal(ui.localOnly(messages[1], 'aa.0'), true)
  assert.equal(socket.sent.length, 0)
  assert.deepEqual(historyMessages(events).map(row => row.turn), ['1:1', null])
  const advanced = events.map(item => item.ts >= 5 ? { ...item, turn_index: 2 } : item)
  assert.deepEqual(historyMessages(advanced).map(row => row.turn), ['1:1', '2:1'])
})

test('reconnect retries edits, never actions, and does not save edits for a closed widget', t => {
  const { chat, root, receive, socket } = fixtureChat(t)
  socket.onopen()
  receive({ type: 'widget', event_id: 'app', payload: { renderer: 'kt.app' } })
  const { messages, ui } = chat.forNode(root)
  const row = messages[0]
  assert.equal(ui.send(row, 'pick', {}, 'app'), true)
  assert.equal(ui.sending.get('app'), 1)
  socket.onclose()
  assert.match(ui.errors.get('app'), /could not be confirmed/)
  ui.setState(row, null, { n: 3 })
  ui.flushPending()
  assert.equal(ui.unsynced.has('app'), true)
  ui.setState(row, null, { n: 5 })
  socket.onopen()
  assert.equal(ui.unsynced.has('app'), false)
  assert.equal(socket.sent.filter(frame => frame.type === 'widget_msg').length, 1)
  assert.deepEqual(socket.sent.at(-1).state, { n: 5 })
  ui.send(row, 'pick', {}, 'app')
  receive({ type: 'widget_ack', event_id: 'app', kind: 'message', status: 'rate_limited' })
  assert.equal(ui.sending.has('app'), false)
  assert.match(ui.errors.get('app'), /Too many/)
  ui.send(row, 'pick', {}, 'app')
  receive({ type: 'widget_ack', event_id: 'app', kind: 'message', status: 'accepted' })
  assert.equal(ui.errors.has('app'), false)
  ui.setState(row, null, { n: 8 })
  receive({ type: 'widget_close', event_id: 'app' })
  ui.flushPending()
  assert.equal(socket.sent.filter(frame => frame.type === 'widget_state').length, 1)
})

test('a finished turn snapshot releases inline edits if the socket missed processing_end', async t => {
  const { chat, socket, root, receive } = fixtureChat(t, url => url.includes('/turn-state')
    ? { processing: false, prompts: [] }
    : { history_page: { stream: 'events', history_id: 'h' }, events: [] })
  socket.onopen()
  await chat.loadHistory(root)
  const turn = { turn_index: 3, branch_id: 1 }
  receive({ type: 'processing_start', ...turn })
  receive({ type: 'text', ...turn, content: '<ui><state n={2}/><slider bind="n"/></ui>' })
  const { messages, ui } = chat.forNode(root)
  ui.setState(messages.at(-1), '23456789.0', { n: 5 })
  ui.flushPending()
  assert.deepEqual(socket.sent, [clientHello])
  await chat.loadHistory(root)
  assert.equal(chat.forNode(root).streamingId, '3:1')
  assert.deepEqual(socket.sent, [clientHello])
  socket.onopen()
  await chat.loadHistory(root)
  await chat.loadHistory(root)
  assert.deepEqual(socket.sent.slice(2), [{
    type: 'inline_ui_state', target: 'root', ui_turn: 3, ui_branch: 1, block: '23456789.0', state: { n: 5 },
  }])
})

test('rich widgets reconcile live state, recorded patches, messages and closure', t => {
  const { chat, socket, root, receive } = fixtureChat(t)
  socket.onopen()
  const { messages, ui } = chat.forNode(root)
  const spec = { root: { type: 'text', value: 'A' } }
  receive({ type: 'widget', ts: 10, event_id: 'w1', payload: { renderer: 'kt.ui', spec } })
  receive({ type: 'widget_state', ts: 12, event_id: 'w1', state: { n: 2 } })
  const history = historyMessages([
    { type: 'widget', widget_id: 'w1', renderer: 'kt.ui', ts: 10, spec },
    { type: 'widget_state', widget_id: 'w1', ts: 11, state: { n: 1 } },
    { type: 'widget_update', widget_id: 'w1', ts: 13, patch: { spec: { root: { type: 'text', value: 'B' } } } },
  ])
  for (const row of history) mergeMessage(messages, row)
  assert.equal(messages.length, 1)
  const row = messages[0]
  assert.equal(row.role, 'widget')
  assert.equal(row.spec.root.value, 'B')
  assert.deepEqual(row.state, { n: 2 })
  ui.setState(row, null, { n: 3 })
  assert.equal(ui.send(row, 'choose', { n: 3 }), true)
  assert.deepEqual(socket.sent.slice(-2), [
    { type: 'widget_state', target: 'root', event_id: 'w1', state: { n: 3 } },
    { type: 'widget_msg', target: 'root', event_id: 'w1', origin: 'renderer', name: 'choose', data: { n: 3 } },
  ])
  receive({ type: 'widget_ack', event_id: 'w1', kind: 'message', status: 'unknown' })
  assert.ok(ui.errors.get('w1'))
  receive({ type: 'widget_close', event_id: 'w1' })
  assert.equal(ui.send(row, 'choose', {}), false)
  assert.equal(row.closed, true)
})
