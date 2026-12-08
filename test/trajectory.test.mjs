import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createTrajectory, normalizeEvent, previewText, projectTrajectory, searchText, timelineFocus, timelineModel,
} from '../web/src/stores/trajectory.js'

const KEY = 'creature:root_1'

function persisted(events, turn = 1) {
  return events.map((event, index) => ({
    event_id: index + 1, ts: 1796218190000 + index * 100, turn_index: turn, branch_id: 1,
    _history_key: `events:root:${index + 1}`, ...event,
  }))
}

function project(events) {
  return projectTrajectory(events.map(event => normalizeEvent(event, event._history_key, event.event_id)).filter(Boolean))
}

function fixture(t, respond) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(String(url))
    return Response.json(await respond(String(url), options))
  })
  const graph = { value: { graph_id: 'team', channels: [], creatures: [{ creature_id: 'root_1', name: 'root' }] } }
  return { trajectory: createTrajectory(graph), graph, requests }
}

test('folds a persisted turn into user input, model call groups, tools and usage', () => {
  const { sections, records } = project(persisted([
    { type: 'user_input', content: 'Where am I?', pending_id: 'p1' },
    { type: 'user_message', content: 'Where am I?', pending_id: 'p1' },
    { type: 'processing_start' },
    { type: 'assistant_round_start' },
    { type: 'tool_call', name: 'bash', call_id: 'bash_1', args: { command: 'pwd' }, tool_call_id: 'call_1' },
    { type: 'assistant_message', message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1' }] }, round_start_event_id: 4 },
    { type: 'token_usage', prompt_tokens: 4935, completion_tokens: 22, cached_tokens: 0, total_tokens: 4957 },
    { type: 'tool_result', call_id: 'bash_1', exit_code: 0, output: '/project\n' },
    { type: 'assistant_round_start' },
    { type: 'text_chunk', content: 'You are in ' },
    { type: 'text_chunk', content: '`/project`.' },
    { type: 'assistant_message', message: { role: 'assistant', content: 'You are in `/project`.' }, round_start_event_id: 9 },
    { type: 'token_usage', prompt_tokens: 4982, completion_tokens: 28, cached_tokens: 4864, total_tokens: 5010 },
    { type: 'cache_stats', cache_read: 4864, cache_write: 0, cache_hit_ratio: 0.976 },
    { type: 'turn_token_usage', prompt_tokens: 9917, completion_tokens: 50, cached_tokens: 4864, total_tokens: 9967 },
    { type: 'processing_end' },
  ]))

  assert.equal(sections.length, 1)
  assert.equal(sections[0].turn, '1:1')
  assert.deepEqual(sections[0].calls.map(call => call.index), [1, 2])
  assert.deepEqual(records.map(record => record.kind), ['user', 'tool', 'assistant'])

  const [user, tool, assistant] = records
  assert.equal(user.text, 'Where am I?')
  assert.equal(tool.state, 'done')
  assert.equal(tool.call, 1)
  assert.equal(tool.text, 'bash · {"command":"pwd"}')
  assert.equal(tool.result, '/project')
  assert.equal(tool.durationMs, 300)
  assert.equal(assistant.call, 2)
  assert.equal(assistant.text, 'You are in /project.')
  assert.equal(assistant.detail.content, 'You are in `/project`.')
  assert.equal(assistant.usage.prompt, 4982)

  assert.equal(sections[0].calls[0].assistant, null)
  assert.equal(sections[0].calls[0].usage.prompt, 4935)
  assert.equal(sections[0].calls[1].cache.ratio, 0.976)
  assert.equal(sections[0].usage.total, 9967)
})

test('keeps a streaming reply and a running tool from live frames without duplicating the typed mirror', t => {
  const { trajectory } = fixture(t, () => ({}))
  const turn = { turn_index: 2, branch_id: 1 }
  trajectory.record(KEY, { type: 'processing_start', ts: 2000, ...turn })
  trajectory.record(KEY, { type: 'text', content: 'Checking', ts: 2001, ...turn })
  const start = { type: 'activity', activity_type: 'tool_start', id: 'tool_start_1', name: 'bash', job_id: 'bash_9', args: { command: 'ls' }, ts: 2002, ...turn }
  trajectory.record(KEY, start)
  trajectory.record(KEY, { ...start, type: 'tool_start' })

  let { records } = projectTrajectory(trajectory.forNode(KEY).events)
  assert.deepEqual(records.map(record => record.kind), ['assistant', 'tool'])
  assert.equal(records[0].text, 'Checking')
  assert.equal(records[1].state, 'running')
  assert.equal(records[1].jobId, 'bash_9')
  assert.equal(records[1].result, '')

  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_done', id: 'tool_done_1', name: 'bash', job_id: 'bash_9', result: 'a b', exit_code: 0, ts: 2003, ...turn })
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_error', id: 'tool_error_1', name: 'bash', job_id: 'bash_9', error: 'boom', exit_code: 1, ts: 2004, ...turn })
  records = projectTrajectory(trajectory.forNode(KEY).events).records
  assert.equal(records.length, 2)
  assert.equal(records[1].state, 'failed')
  assert.equal(records[1].result, 'boom')
  assert.equal(records[1].detail.exitCode, 1)
})

test('marks records before a context clear and inside a compaction range as out of context', () => {
  const { records } = project(persisted([
    { type: 'user_input', content: 'first', pending_id: 'p1' },
    { type: 'assistant_round_start' },
    { type: 'text_chunk', content: 'old answer' },
    { type: 'token_usage', prompt_tokens: 10 },
    { type: 'processing_end' },
    { type: 'context_cleared', messages_cleared: 4 },
    { type: 'user_input', content: 'second', pending_id: 'p2' },
    { type: 'assistant_round_start' },
    { type: 'text_chunk', content: 'compacted answer' },
    { type: 'token_usage', prompt_tokens: 12 },
    { type: 'processing_end' },
    { type: 'compact_complete', round: 1, summary: 'Earlier talk', messages_compacted: 2, replaced_from_event_id: 8, replaced_to_event_id: 11 },
    { type: 'user_input', content: 'third', pending_id: 'p3' },
    { type: 'assistant_round_start' },
    { type: 'text_chunk', content: 'live answer' },
    { type: 'token_usage', prompt_tokens: 14 },
    { type: 'processing_end' },
  ]))

  // The clear and compaction markers keep no membership of their own.
  assert.deepEqual(records.map(record => record.context), [
    'cleared', 'cleared', 'in', 'unknown', 'compacted', 'in', 'in', 'in',
  ])
  const compaction = records.find(record => record.title === 'Context compacted')
  assert.equal(compaction.detail.summary, 'Earlier talk')
  assert.equal(compaction.text, 'Earlier talk')
})

test('records sub-agent runs with their tools and the jobs moved to background', () => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const { records, promoted } = project(persisted([
    { type: 'subagent_call', name: 'explorer', job_id: jobId, task: 'Find usages', background: true, llm_name: 'p/model', model: 'model' },
    { type: 'subagent_tool', subagent: 'explorer', tool_name: 'grep', activity: 'start', detail: 'pattern', job_id: jobId },
    { type: 'subagent_token_usage', name: 'explorer', job_id: jobId, prompt_tokens: 100, completion_tokens: 20, cached_tokens: 10, total_tokens: 120 },
    { type: 'activity:task_promoted', job_id: 'bash_7' },
    { type: 'subagent_result', name: 'explorer', job_id: jobId, output: 'Found 3', turns: 2, duration: 4.5, prompt_tokens: 300, completion_tokens: 50, cached_tokens: 30, total_tokens: 350, success: true },
    { type: 'background_result', job_id: 'bash_7', kind: 'tool', label: 'bash_7' },
  ]))

  const subagent = records.find(record => record.kind === 'subagent')
  assert.equal(subagent.state, 'done')
  assert.equal(subagent.text, 'explorer · Find usages')
  assert.equal(subagent.result, 'Found 3')
  assert.equal(subagent.usage.total, 350)
  assert.deepEqual(subagent.children.map(child => [child.tool, child.activity]), [['grep', 'start']])
  assert.deepEqual([...promoted], ['bash_7'])
  assert.deepEqual(records.filter(record => record.kind === 'job').map(record => record.title), ['Moved to background', 'Background result delivered'])
})

test('merges history pages by key and drops the live frames a page already holds', async t => {
  const tail = {
    events: [
      { type: 'text', content: 'first', ts: 1000, _history_key: 'k1' },
      { type: 'text', content: 'second', ts: 2000, _history_key: 'k2' },
    ],
    messages: [],
    history_page: { stream: 'events', history_id: 'h', has_older: true, before: 'b1' },
  }
  const older = {
    events: [{ type: 'text', content: 'zero', ts: 500, _history_key: 'k0' }],
    messages: [],
    history_page: { stream: 'events', history_id: 'h', has_older: false, before: null },
  }
  const { trajectory, graph, requests } = fixture(t, url => (url.includes('before=b1') ? older : tail))
  trajectory.record(KEY, { type: 'text', content: 'covered', ts: 1500 })
  trajectory.record(KEY, { type: 'text', content: 'newer', ts: 2500 })

  assert.equal(await trajectory.load(KEY), true)
  const state = trajectory.forNode(KEY)
  assert.deepEqual(state.events.map(event => event.raw.content), ['first', 'second', 'newer'])
  assert.equal(state.loaded, true)

  await trajectory.load(KEY)
  assert.equal(state.events.length, 3)

  assert.equal(await trajectory.load(KEY, graph.value, true), true)
  assert.deepEqual(state.events.map(event => event.raw.content), ['zero', 'first', 'second', 'newer'])
  assert.match(requests.at(-1), /before=b1&history_id=h&stream=events/)
})

test('restores a bounded record through its history detail reference', async t => {
  const page = {
    events: [
      { type: 'tool_call', name: 'bash', call_id: 'bash_1', args: { command: 'ls' }, ts: 1000, _history_key: 'k1' },
      { type: 'tool_result', call_id: 'bash_1', exit_code: 0, output: 'preview…', ts: 1100, _history_key: 'k2', _history_detail: 'token' },
    ],
    messages: [],
    history_page: { stream: 'events', history_id: 'h', has_older: false },
  }
  const { trajectory } = fixture(t, url => (url.includes('/history/detail') ? { record: { type: 'tool_result', call_id: 'bash_1', exit_code: 0, output: 'full output' } } : page))
  await trajectory.load(KEY)
  const record = projectTrajectory(trajectory.forNode(KEY).events).records[0]
  assert.equal(record.result, 'preview…')
  assert.equal(record.truncated, true)

  assert.equal(await trajectory.loadDetail(KEY, record.id), true)
  const restored = projectTrajectory(trajectory.forNode(KEY).events).records[0]
  assert.equal(restored.result, 'full output')
  assert.equal(restored.truncated, false)
  assert.equal(await trajectory.loadDetail(KEY, record.id), false)
})

test('summarizes mixed media, files and text without searching image bytes', () => {
  const path = '/api/sessions/team/artifacts/'
  const { records } = project(persisted([{
    type: 'tool_result', name: 'read', call_id: 'mixed', output: [
      { type: 'text', text: 'Three attachments' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJDREVGRw==' }, meta: { source_name: 'lake.png' } },
      { type: 'file', file: { path: `${path}clip.mp4`, name: 'clip.mp4', mime: 'video/mp4' } },
      { type: 'file', file: { name: 'notes.txt', content: 'plain file text' } },
    ],
    tool_metadata: { artifacts: [{ url: `${path}clip.mp4`, relative_path: 'clip.mp4', kind: 'video' }] },
  }]))
  const [row] = records
  assert.equal(row.result, 'Three attachments · 1 image · 1 video · 1 file')
  assert.deepEqual(row.detail.media.map(item => [item.kind, item.name]), [['image', 'lake.png'], ['video', 'clip.mp4'], ['file', 'notes.txt']])
  assert.match(searchText(row), /lake\.png/)
  assert.match(searchText(row), /clip\.mp4/)
  assert.match(searchText(row), /plain file text/)
  assert.doesNotMatch(searchText(row), /qujdrevgrw|base64/)
})

test('carries a live image into bounded history and loads the full media from a snapshot', async t => {
  const url = '/api/sessions/team/artifacts/lake.png'
  const output = [{ type: 'image_url', image_url: { url }, meta: { source_name: 'lake.png' } }]
  const preview = { type: 'tool_result', name: 'image_gen', call_id: 'image_gen_1', ts: 1200, _history_key: 'k', _history_detail: 'token' }
  const snapshot = { role: 'tool', name: 'image_gen', tool_call_id: 'image_gen_1', timestamp: 1200, _history_key: 's', _history_detail: 'snapshot-token' }
  const { trajectory } = fixture(t, request => {
    if (request.includes('/history/detail')) return { record: { ...snapshot, content: output } }
    if (request.includes('worker')) return { messages: [snapshot], history_page: { stream: 'snapshot', history_id: 's' } }
    return { events: [preview], history_page: { stream: 'events', history_id: 'h' } }
  })
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_done', job_id: preview.call_id, name: preview.name, ts: 1100, output: '', result: output })
  await trajectory.load(KEY)
  const [record] = projectTrajectory(trajectory.forNode(KEY).events).records
  assert.equal(record.result, '1 image')
  assert.deepEqual(record.detail.media.map(item => item.url), [url])
  assert.equal(record.truncated, true)

  const worker = 'creature:worker_1'
  await trajectory.load(worker)
  const read = () => projectTrajectory(trajectory.forNode(worker).events).records[0]
  assert.equal(read().truncated, true)
  assert.equal(await trajectory.loadDetail(worker, read().id), true)
  assert.equal(read().result, '1 image')
  assert.equal(read().truncated, false)
})

test('lays records out on three lanes and focuses the spans inside a range', () => {
  const { sections, records } = project(persisted([
    { type: 'user_input', content: 'Where am I?', pending_id: 'p1' },
    { type: 'assistant_round_start' },
    { type: 'tool_call', name: 'bash', call_id: 'bash_1', args: { command: 'pwd' }, tool_call_id: 'call_1' },
    { type: 'tool_result', call_id: 'bash_1', exit_code: 1, error: 'boom' },
    { type: 'assistant_round_start' },
    { type: 'assistant_message', message: { role: 'assistant', content: 'In /project' }, round_start_event_id: 5 },
  ]))
  assert.deepEqual(records.map(record => record.kind), ['user', 'tool', 'assistant'])

  const sequence = timelineModel(sections)
  assert.deepEqual(sequence.spans.map(span => [span.kind, span.lane, span.start, span.end]), [
    ['user', 0, 0, 1], ['tool', 2, 1, 2], ['assistant', 1, 2, 3],
  ])
  assert.equal(sequence.spans[1].error, true)
  assert.deepEqual(sequence.boundaries.map(boundary => boundary.time), [0])
  assert.deepEqual([...timelineFocus(sequence, { start: 1, end: 2 })], [records[1].id])
  assert.equal(timelineFocus(sequence, null), null)

  // Recorded times: the tool runs from its call to its result, the others are instants.
  const duration = timelineModel(sections, 'duration')
  assert.deepEqual(duration.spans.map(span => [span.start - 1796218190000, span.end - 1796218190000]), [[0, 0], [200, 300], [500, 500]])
  assert.equal(timelineModel([], 'duration'), null)

  assert.equal(searchText(records[1]).includes('pwd'), true)
  assert.equal(searchText(records[1]).includes('boom'), true)
  assert.equal(searchText(records[2]).includes('project'), true)
})

test('projects a sub-agent run from its messages and the tool activity its parent recorded', t => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const { trajectory } = fixture(t, () => ({}))
  trajectory.record(KEY, { type: 'activity', activity_type: 'subagent_start', id: 'a', name: 'explorer', job_id: jobId, task: 'Find usages', ts: 1 })
  trajectory.record(KEY, { type: 'activity', activity_type: 'subagent_tool_start', id: 'b', subagent: 'explorer', job_id: jobId, tool_name: 'grep', detail: 'pattern', ts: 2 })
  trajectory.record(KEY, { type: 'activity', activity_type: 'subagent_tool_done', id: 'c', subagent: 'explorer', job_id: jobId, tool_name: 'grep', detail: '3 matches', ts: 3 })
  const messages = [
    { role: 'user', content: 'Find usages' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'grep', arguments: '{"pattern":"x"}' } }] },
    { role: 'tool', content: '3 matches', tool_call_id: 'c1' },
    { role: 'assistant', content: 'Found 3' },
  ]

  const state = trajectory.forSubagent(KEY, jobId, messages)
  assert.equal(state.snapshot, true)
  const running = projectTrajectory(state.events)
  assert.deepEqual(running.records.map(record => record.kind), ['user', 'tool', 'assistant', 'subagent'])
  const activity = running.records.at(-1)
  assert.equal(activity.title, 'explorer tool activity')
  assert.equal(activity.state, 'running')
  assert.deepEqual(activity.children.map(child => [child.tool, child.activity]), [['grep', 'start'], ['grep', 'done']])

  const finished = projectTrajectory(trajectory.forSubagent(KEY, jobId, messages, 'done').events)
  assert.equal(finished.records.at(-1).state, 'done')
  assert.equal(finished.records.at(-1).result, '')
})

test('files a sub-agent tool record under the id its chat row links to, with the result its model does not tag', t => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const { trajectory } = fixture(t, () => ({}))
  const messages = [
    { role: 'assistant', content: '', tool_calls: [
      { id: 'c1', function: { name: 'read', arguments: '{"path":"x.txt"}' } },
      { id: 'c2', function: { name: 'write', arguments: '{"path":"y.txt","content":"y"}' } },
    ] },
    { role: 'tool', name: 'read', tool_call_id: 'c1', content: '[read]\n     1→x' },
    { role: 'tool', name: 'write', tool_call_id: 'c2', content: '[write] Error: Permission denied' },
  ]
  const { records } = projectTrajectory(trajectory.forSubagent(KEY, jobId, messages, 'done').events)
  assert.deepEqual(records.filter(record => record.kind === 'tool').map(record => [
    record.id, record.state, record.detail.output, record.detail.error,
  ]), [
    ['tool:c1', 'done', '     1→x', ''],
    ['tool:c2', 'failed', '', 'Permission denied'],
  ])
})

test('loads the current system prompt sections and keeps the last value when a refresh fails', async t => {
  const sections = {
    text: 'You are root.\n\n## Tools\n- bash\n\n<!-- runtime-graph -->\nchannels\n<!-- /runtime-graph -->',
    base: 'You are root.', framework: '## Tools\n- bash',
    graph: '<!-- runtime-graph -->\nchannels\n<!-- /runtime-graph -->', appends: [],
  }
  let fail = false
  const { trajectory, requests } = fixture(t, url => {
    if (!url.includes('/system-prompt')) return {}
    if (fail) throw new Error('prompt unavailable')
    return sections
  })

  assert.deepEqual(await trajectory.loadPrompt(KEY), sections)
  assert.match(requests.at(-1), /\/api\/workbench\/sessions\/team\/creatures\/root_1\/system-prompt$/)
  assert.deepEqual(trajectory.forNode(KEY).prompt, sections)

  fail = true
  assert.deepEqual(await trajectory.loadPrompt(KEY), sections)
  assert.equal(trajectory.forNode(KEY).promptError, 'prompt unavailable')

  // A turn that ends while the prompt is on screen reads it again.
  fail = false
  trajectory.forNode(KEY).promptError = ''
  trajectory.record(KEY, { type: 'processing_end', ts: 5 })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(trajectory.forNode(KEY).promptError, '')
  assert.match(requests.at(-1), /\/system-prompt$/)

  assert.equal(await trajectory.loadPrompt('channel:team'), null)
})

test('records the frames of a new connection that reuse the ids of the one before', t => {
  const { trajectory } = fixture(t, () => ({}))
  const turn = { turn_index: 2, branch_id: 1 }
  const start = { type: 'activity', activity_type: 'tool_start', id: 'tool_start_0', name: 'bash', job_id: 'bash_old', args: { command: 'ls' }, ts: 2000, ...turn }
  trajectory.record(KEY, start)
  trajectory.record(KEY, { ...start, type: 'tool_start' })
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_done', id: 'tool_done_1', name: 'bash', job_id: 'bash_old', result: 'a b', exit_code: 0, ts: 2001, ...turn })

  // The connection drops, and the next one numbers its frames from the start again.
  const again = { ...start, job_id: 'bash_new', args: { command: 'pwd' }, ts: 3000 }
  trajectory.record(KEY, again, 1)
  trajectory.record(KEY, { ...again, type: 'tool_start' }, 1)
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_done', id: 'tool_done_1', name: 'bash', job_id: 'bash_new', result: '/project', exit_code: 0, ts: 3001, ...turn }, 1)

  const { records } = projectTrajectory(trajectory.forNode(KEY).events)
  assert.deepEqual(records.map(record => [record.id, record.state, record.result]), [
    ['tool:bash_old', 'done', 'a b'], ['tool:bash_new', 'done', '/project'],
  ])
})

test('keeps the live frames of a job a bounded tail page does not hold', async t => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const turn = { turn_index: 1, branch_id: 1 }
  const tail = { type: 'text', content: 'later', ts: 100, _history_key: 'k1' }
  const page = events => ({ events, messages: [], history_page: { stream: 'events', history_id: 'h', has_older: true, before: 'b1' } })
  const pages = [page([tail]), page([{ type: 'tool_result', call_id: 'bash_long_running', name: 'bash', output: '/project', exit_code: 0, ts: 50, _history_key: 'k0' }, tail])]
  const { trajectory } = fixture(t, () => pages.shift() || page([tail]))
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_start', id: 'tool_start_0', name: 'bash', job_id: 'bash_long_running', args: { command: 'sleep 600' }, ts: 1, ...turn })
  trajectory.record(KEY, { type: 'activity', activity_type: 'subagent_start', id: 'subagent_start_1', name: 'explorer', job_id: jobId, task: 'Find usages', ts: 2, ...turn })
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_start', id: 'tool_start_2', name: 'bash', job_id: 'bash_done', args: { command: 'pwd' }, ts: 3, ...turn })
  trajectory.record(KEY, { type: 'activity', activity_type: 'tool_done', id: 'tool_done_3', name: 'bash', job_id: 'bash_done', result: '/project', exit_code: 0, ts: 4, ...turn })

  // The page is the last page of a longer log, so it holds none of these.
  await trajectory.load(KEY)
  const { records } = projectTrajectory(trajectory.forNode(KEY).events)
  assert.deepEqual(records.map(record => [record.id, record.state]), [
    ['tool:bash_long_running', 'running'], [`subagent:${jobId}`, 'running'], ['tool:bash_done', 'done'], ['assistant:between:1', 'done'],
  ])

  // A page that does hold the job replaces its live frames.
  await trajectory.load(KEY)
  assert.deepEqual(projectTrajectory(trajectory.forNode(KEY).events).records.map(record => [record.id, record.state]), [
    [`subagent:${jobId}`, 'running'], ['tool:bash_done', 'done'], ['tool:bash_long_running', 'done'], ['assistant:between:1', 'done'],
  ])
})

for (const activity of ['tool-only', 'token-only']) {
  test(`keeps a live sub-agent start outside a same-job ${activity} tail`, async t => {
    const jobId = 'agent_explorer_1a2b3c4d'
    const start = { type: 'activity', activity_type: 'subagent_start', id: 'start_0', name: 'explorer', job_id: jobId, task: 'Task must survive', ts: 1 }
    // These are the persisted shapes KT writes; neither contains the task or start time.
    const tail = activity === 'tool-only'
      ? { type: 'subagent_tool', subagent: 'explorer', job_id: jobId, tool_name: 'grep', activity: 'tool_start', detail: 'pattern', ts: 100, _history_key: 'tail' }
      : { type: 'subagent_token_usage', name: 'explorer', job_id: jobId, total_tokens: 120, ts: 100, _history_key: 'tail' }
    const page = (events, hasOlder = true) => ({ events, messages: [], history_page: { stream: 'events', history_id: 'h', has_older: hasOlder, before: hasOlder ? 'b1' : null } })
    const older = { type: 'subagent_call', name: 'explorer', job_id: jobId, task: start.task, ts: 1, _history_key: 'start' }
    const { trajectory, graph } = fixture(t, url => url.includes('before=b1') ? page([older], false) : page([tail]))
    trajectory.record(KEY, start)
    const state = trajectory.forNode(KEY)
    const check = () => {
      const { records } = projectTrajectory(state.events)
      assert.equal(records.length, 1)
      const [run] = records
      assert.deepEqual({ task: run.detail.task, startedAt: run.startedAt, title: run.title, state: run.state }, {
        task: 'Task must survive', startedAt: 1000, title: 'explorer', state: 'running',
      })
      if (activity === 'tool-only') assert.equal(run.children.length, 1)
      else assert.equal(run.usage.total, 120)
    }
    await trajectory.load(KEY)
    check()
    assert.equal(state.events.filter(event => event.kind === 'subagent_call').length, 1)
    for (let i = 0; i < 3; i++) await trajectory.load(KEY)
    check()
    assert.equal(state.events.length, 2)

    // Loading the actual older start replaces its live copy, not its information.
    await trajectory.load(KEY, graph.value, true)
    check()
    assert.equal(state.events.length, 2)
    assert.equal(state.events.filter(event => event.kind === 'subagent_call')[0].key, 'start')
    for (let i = 0; i < 3; i++) await trajectory.load(KEY)
    check()
    assert.equal(state.events.length, 2)
  })
}

async function checkMatchingActivities(t, observedTailTool) {
  const jobId = 'agent_explorer_1a2b3c4d'
  const start = { type: 'activity', activity_type: 'subagent_start', id: 's0', name: 'explorer', job_id: jobId, task: 'Keep every phase', ts: 1 }
  const tool = { type: 'activity', activity_type: 'subagent_tool_start', subagent: 'explorer', job_id: jobId, tool_name: 'grep', detail: 'same pattern' }
  const token = { type: 'activity', activity_type: 'subagent_token_update', name: 'explorer', job_id: jobId }
  const tail = [
    { type: 'subagent_tool', subagent: 'explorer', job_id: jobId, tool_name: 'grep', activity: 'tool_start', detail: 'same pattern', ts: 100, _history_key: 'tool-new' },
    { type: 'subagent_token_usage', name: 'explorer', job_id: jobId, total_tokens: 120, ts: 101.001, _history_key: 'token-new' },
  ]
  const earlier = [
    { type: 'subagent_call', name: 'explorer', job_id: jobId, task: start.task, ts: 1, _history_key: 'start' },
    { ...tail[0], ts: 2.001, _history_key: 'tool-old' },
    { ...tail[1], total_tokens: 10, ts: 3.001, _history_key: 'token-old' },
    { ...tail[0], detail: 'different pattern', ts: 4.001, _history_key: 'tool-other' },
  ]
  let completed = false
  const result = { type: 'subagent_result', name: 'explorer', job_id: jobId, output: 'Found usages', success: true, ts: 200, _history_key: 'result' }
  const { trajectory, graph } = fixture(t, url => ({
    events: url.includes('before=b1') ? earlier : completed ? [result] : tail,
    history_page: { stream: 'events', history_id: 'h', has_older: !url.includes('before=b1'), before: 'b1' },
  }))
  trajectory.record(KEY, start)
  trajectory.record(KEY, { ...start, type: 'subagent_start' }) // same-connection mirror
  trajectory.record(KEY, { ...tool, id: 't1', ts: 2 })
  trajectory.record(KEY, { ...token, id: 'u1', total_tokens: 10, ts: 3 })
  trajectory.record(KEY, { ...tool, id: 't2', detail: 'different pattern', ts: 4 })
  if (observedTailTool) {
    trajectory.record(KEY, { ...tool, id: 't3', ts: 100 })
    trajectory.record(KEY, { ...tool, id: 't3', type: 'subagent_tool_start', ts: 100 })
  }
  trajectory.record(KEY, { ...token, id: 'u2', total_tokens: 120, ts: 101 })
  const state = trajectory.forNode(KEY)
  const run = () => projectTrajectory(state.events).records[0]
  for (let i = 0; i < 4; i++) {
    await trajectory.load(KEY)
    // An incomplete tail cannot identify which occurrence of 'same pattern'
    // was observed. Keep the evidence until the intervening history is loaded.
    assert.equal(state.events.length, observedTailTool ? 8 : 7)
    assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, observedTailTool ? 6 : 5)
    assert.equal(state.events.some(event => event.key.startsWith('live:') && event.kind === 'subagent_tool' && event.ts === 2000), true)
    assert.equal(run().children.length, observedTailTool ? 4 : 3)
    assert.equal(run().usage.total, 120)
    assert.equal(run().detail.task, start.task)
    assert.equal(run().startedAt, 1000)
  }
  for (let i = 0; i < 3; i++) {
    await trajectory.load(KEY, graph.value, true)
    await trajectory.load(KEY)
    assert.equal(state.events.length, 6)
    assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 0)
    assert.equal(run().children.length, 3)
    assert.equal(run().usage.total, 120)
    assert.equal(run().state, 'running')
  }
  // A result closes the run, but does not replace the separately observed start.
  completed = true
  await trajectory.load(KEY)
  assert.equal(run().state, 'done')
  assert.equal(run().result, 'Found usages')
  assert.equal(run().detail.task, start.task)
  assert.equal(run().startedAt, 1000)
  assert.equal(run().children.length, 3)
  assert.equal(state.events.length, 7)
}

for (const observedTailTool of [true, false]) {
  test(`replaces only matching sub-agent activities once as history expands (live tail tool: ${observedTailTool})`, async t => {
    await checkMatchingActivities(t, observedTailTool)
  })
}

for (const schedule of ['history-first', 'live-first', 'affinity-delayed']) {
  test(`deduplicates real KT sub-agent sink shapes after complete history (${schedule})`, async t => {
    const jobId = 'agent_explorer_1a2b3c4d'
    const usage = { prompt_tokens: 20, completion_tokens: 5, cached_tokens: 0, total_tokens: 25 }
    const delta = schedule === 'history-first' ? -0.001 : 0.001
    const delayed = schedule === 'affinity-delayed'
    const start = { type: 'subagent_call', job_id: jobId, name: 'explorer', task: 'Task must survive', ts: delayed ? 200 : 1, event_id: 1, _history_key: 'h0' }
    // Startup emits '[explorer] [grep] pattern'. StreamOutput strips only
    // '[explorer]', while SessionOutput persists metadata.detail ('pattern').
    const tail = [
      { type: 'subagent_tool', job_id: jobId, subagent: 'explorer', tool_name: 'grep', activity: 'tool_start', detail: 'pattern', ts: delayed ? 201 : 100 + delta, event_id: 2, _history_key: 'h1' },
      { type: 'subagent_token_usage', job_id: jobId, name: 'explorer', ...usage, ts: delayed ? 202 : 101 + delta, event_id: 3, _history_key: 'h2' },
      { type: 'text_chunk', content: 'later', ts: delayed ? 203 : 102, event_id: 4, _history_key: 'h3' },
    ]
    const { trajectory, graph } = fixture(t, url => ({
      events: url.includes('before=b1') ? [start] : tail, messages: [],
      history_page: { stream: 'events', history_id: 'h', has_older: !url.includes('before=b1'), before: 'b1' },
    }))
    trajectory.record(KEY, { type: 'subagent_start', job_id: jobId, name: 'explorer', task: start.task, ts: 1 })
    const tool = { type: 'activity', activity_type: 'subagent_tool_start', id: 't1', job_id: jobId, subagent: 'explorer', tool: 'grep', detail: '[grep] pattern', ts: 100 }
    trajectory.record(KEY, tool)
    trajectory.record(KEY, { ...tool, type: 'subagent_tool_start' })
    trajectory.record(KEY, { type: 'activity', activity_type: 'subagent_token_update', job_id: jobId, ...usage, ts: 101 })
    await trajectory.load(KEY)
    await trajectory.load(KEY, graph.value, true)
    for (let i = 0; i < 3; i++) await trajectory.load(KEY)
    const { events } = trajectory.forNode(KEY)
    const run = projectTrajectory(events).records.find(record => record.kind === 'subagent')
    assert.deepEqual({ children: run.children.map(child => child.detail), tokens: events.filter(event => event.kind === 'subagent_token').length }, {
      children: ['pattern'], tokens: 1,
    })
    assert.equal(events.filter(event => event.key.startsWith('live:')).length, 0)
    assert.equal(run.detail.task, start.task)
    assert.equal(run.startedAt, 1000)
    assert.equal(run.title, 'explorer')
    assert.equal(run.state, 'running')
    assert.equal(run.usage.total, 25) // The old bug duplicated events, not the total.
  })
}

test('normalizes only one known live tool label and preserves bracketed body text', () => {
  const base = { job_id: 'J', subagent: 'explorer', tool: 'grep', ts: 1 }
  const live = detail => normalizeEvent({ ...base, type: 'activity', activity_type: 'subagent_tool_start', detail }, 'live:1')
  const history = detail => normalizeEvent({ ...base, type: 'subagent_tool', activity: 'tool_start', detail }, 'h1')
  assert.equal(live('[grep] [grep] literal [read] body').detail, '[grep] literal [read] body')
  assert.equal(history('[grep] literal [read] body').detail, '[grep] literal [read] body')
  assert.equal(live('[read] literal [grep] body').detail, '[read] literal [grep] body')
  assert.equal(live('plain [grep] body').detail, 'plain [grep] body')
})

test('does not consume an older same-payload activity across a history gap or on duplicate loads', async t => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const call = { type: 'subagent_call', job_id: jobId, name: 'explorer', task: 'Preserve both occurrences', ts: 1, event_id: 1, _history_key: 'h0' }
  const tool = { type: 'subagent_tool', job_id: jobId, subagent: 'explorer', tool_name: 'grep', activity: 'tool_start', detail: 'pattern' }
  const old = { ...tool, ts: 2, event_id: 2, _history_key: 'h-old' }
  const recent = { ...tool, ts: 100, event_id: 3, _history_key: 'h-new' }
  let headOnly = true
  const { trajectory, graph } = fixture(t, url => {
    const older = url.includes('before=b1')
    return {
      events: headOnly ? [call] : older ? [call, old] : [recent],
      history_page: { stream: 'events', history_id: 'h', has_older: !headOnly && !older, before: 'b1' },
    }
  })
  trajectory.record(KEY, { type: 'subagent_start', job_id: jobId, name: 'explorer', task: call.task, ts: 1 })
  const activity = { type: 'activity', activity_type: 'subagent_tool_start', job_id: jobId, subagent: 'explorer', tool: 'grep', detail: '[grep] pattern' }
  trajectory.record(KEY, { ...activity, id: 'old', ts: 2 })
  await trajectory.load(KEY)
  headOnly = false
  const state = trajectory.forNode(KEY)
  for (let i = 0; i < 3; i++) {
    await trajectory.load(KEY)
    assert.equal(state.historyComplete, false)
    assert.equal(state.events.some(event => event.key.startsWith('live:') && event.raw.id === 'old'), true)
    assert.equal(state.events.length, 3)
  }
  // The real tail copy arrives late. It must not retroactively justify deleting
  // the older occurrence while the intervening persisted page is still missing.
  trajectory.record(KEY, { ...activity, id: 'new', ts: 100.001 })
  await trajectory.load(KEY)
  assert.equal(state.events.length, 4)
  await trajectory.load(KEY, graph.value, true)
  assert.equal(state.historyComplete, true)
  assert.equal(state.events.length, 3)
  assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 0)
  assert.equal(projectTrajectory(state.events).records[0].children.length, 2)
  for (let i = 0; i < 3; i++) await trajectory.load(KEY)
  assert.equal(state.events.length, 3)
})

test('keeps ambiguous repeated activities and activities after a connection gap', async t => {
  const jobId = 'agent_explorer_1a2b3c4d'
  const start = { type: 'subagent_call', job_id: jobId, name: 'explorer', task: 'Ambiguous occurrences', ts: 1, event_id: 1, _history_key: 'h0' }
  const tool = { type: 'subagent_tool', job_id: jobId, subagent: 'explorer', tool_name: 'grep', activity: 'tool_start', detail: 'pattern' }
  const history = [start, { ...tool, ts: 2, event_id: 2, _history_key: 'h1' }, { ...tool, ts: 3, event_id: 3, _history_key: 'h2' }]
  const { trajectory } = fixture(t, () => ({ events: history, history_page: { stream: 'events', history_id: 'h', has_older: false } }))
  trajectory.record(KEY, { type: 'subagent_start', job_id: jobId, name: 'explorer', task: start.task, ts: 1 })
  const activity = { type: 'activity', activity_type: 'subagent_tool_start', id: 'tool_0', job_id: jobId, subagent: 'explorer', tool: 'grep', detail: '[grep] pattern' }
  trajectory.record(KEY, { ...activity, ts: 2 })
  for (let i = 0; i < 3; i++) await trajectory.load(KEY)
  const state = trajectory.forNode(KEY)
  // One observed occurrence cannot be assigned uniquely to two identical stored
  // occurrences. No time-window guess may erase it.
  assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 1)
  assert.equal(state.events.length, 4)
  trajectory.record(KEY, { ...activity, ts: 3 }, 1)
  trajectory.record(KEY, { ...activity, type: 'subagent_tool_start', ts: 3 }, 1)
  await trajectory.load(KEY)
  assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 2)
  assert.equal(state.events.length, 5)
})

for (const reset of ['history-id', 'cursor-reset']) {
  test(`serializes refresh/older requests and invalidates continuity on ${reset}`, async t => {
    const jobId = 'agent_explorer_1a2b3c4d'
    const start = { type: 'subagent_call', job_id: jobId, name: 'explorer', task: 'Observed task', ts: 1, event_id: 1, _history_key: 'h0' }
    const tool = { type: 'subagent_tool', job_id: jobId, subagent: 'explorer', tool_name: 'grep', activity: 'tool_start', detail: 'pattern', ts: 2, event_id: 2, _history_key: 'h1' }
    let release
    const gate = new Promise(resolve => { release = resolve })
    let mode = 'initial'
    const { trajectory, graph, requests } = fixture(t, async url => {
      const older = url.includes('before=b1')
      if (mode === 'initial' && older) await gate
      if (mode === 'reset' && older) {
        mode = 'new'
        return { events: [], history_page: { stream: 'events', history_id: 'h', has_older: false, reset_required: true } }
      }
      const replacement = mode !== 'initial'
      return {
        events: replacement ? [{ ...tool, detail: 'new history pattern' }] : older ? [start] : [tool],
        history_page: { stream: 'events', history_id: replacement && reset === 'history-id' ? 'new-h' : 'h', has_older: replacement || !older, before: 'b1' },
      }
    })
    trajectory.record(KEY, { type: 'subagent_start', job_id: jobId, name: 'explorer', task: start.task, ts: 1 })
    trajectory.record(KEY, { type: 'activity', activity_type: 'subagent_tool_start', job_id: jobId, subagent: 'explorer', tool: 'grep', detail: '[grep] pattern', ts: 2 })
    await trajectory.load(KEY)
    const loadingOlder = trajectory.load(KEY, graph.value, true)
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(await trajectory.load(KEY), false)
    assert.equal(await trajectory.load(KEY, graph.value, true), false)
    assert.equal(requests.length, 2)
    release()
    assert.equal(await loadingOlder, true)
    const state = trajectory.forNode(KEY)
    assert.equal(state.historyComplete, true)
    assert.equal(state.events.length, 2)
    assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 0)
    mode = reset === 'history-id' ? 'new' : 'reset'
    assert.equal(await trajectory.load(KEY, graph.value, reset === 'cursor-reset'), true)
    assert.equal(state.historyComplete, false)
    assert.equal(state.events.length, 3)
    assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 2)
    assert.equal(state.events.find(event => event.key === 'h1').detail, 'new history pattern')
    assert.equal(projectTrajectory(state.events).records[0].detail.task, 'Observed task')
    assert.equal(state.loading, false)
    assert.equal(state.older, false)
  })
}

test('does not certify unreadable physical history as complete', async t => {
  const { trajectory } = fixture(t, () => ({
    events: [{ _history_key: 'missing', _history_unavailable: true }],
    history_page: { stream: 'events', history_id: 'h', has_older: false },
  }))
  await trajectory.load(KEY)
  assert.equal(trajectory.forNode(KEY).historyComplete, false)
})

for (const preconfirmed of [false, true]) {
  test(`revokes completeness on overlapping unavailable history and recovers readable copies (prior copy: ${preconfirmed})`, async t => {
    const jobId = 'agent_explorer_1a2b3c4d'
    const start = { type: 'subagent_call', job_id: jobId, name: 'explorer', task: 'Keep both occurrences', ts: 1, event_id: 1, _history_key: 's' }
    const tool = { type: 'subagent_tool', job_id: jobId, subagent: 'explorer', tool_name: 'grep', activity: 'tool_start', detail: 'pattern' }
    const first = { ...tool, ts: 2.001, event_id: 2, _history_key: 'h1' }
    const second = { ...tool, ts: 3.001, event_id: 3, _history_key: 'h2' }
    // KT _page preserves physical refs on read failure, so the page can overlap
    // the old complete page and still say has_older=false/reset_required=false.
    const unavailable = { _history_key: 'h1', _history_unavailable: true, _history_detail: 'unreadable-ref' }
    let mode = 'initial'
    const { trajectory } = fixture(t, () => ({
      events: mode === 'initial' ? preconfirmed ? [start, first] : [start]
        : mode === 'bad' ? [start, unavailable, second] : [start, first, second],
      history_page: { stream: 'events', history_id: 'h', has_older: false, reset_required: false, before: 'b0' },
    }))
    trajectory.record(KEY, { type: 'subagent_start', job_id: jobId, name: 'explorer', task: start.task, ts: 1 })
    const activity = { type: 'activity', activity_type: 'subagent_tool_start', job_id: jobId, subagent: 'explorer', tool: 'grep', detail: '[grep] pattern' }
    if (preconfirmed) trajectory.record(KEY, { ...activity, id: 'x1', ts: 2 })
    await trajectory.load(KEY)
    const state = trajectory.forNode(KEY)
    assert.equal(state.historyComplete, true)
    assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 0)
    if (!preconfirmed) trajectory.record(KEY, { ...activity, id: 'x1', ts: 2 })
    trajectory.record(KEY, { ...activity, id: 'x2', ts: 3 })
    mode = 'bad'
    for (let i = 0; i < 3; i++) {
      await trajectory.load(KEY)
      const observedIds = state.events.filter(event => event.key.startsWith('live:') && event.kind === 'subagent_tool').map(event => event.raw.id)
      assert.deepEqual({ complete: state.historyComplete, reliable: state.historyReliable, observedIds }, {
        complete: false, reliable: false, observedIds: ['x1', 'x2'],
      })
      assert.equal(state.events.length, preconfirmed ? 5 : 4)
      const run = projectTrajectory(state.events).records[0]
      assert.equal(run.detail.task, start.task)
      assert.equal(run.startedAt, 1000)
      assert.equal(run.state, 'running')
    }
    mode = 'readable'
    for (let i = 0; i < 3; i++) {
      await trajectory.load(KEY)
      assert.equal(state.historyComplete, true)
      assert.equal(state.historyReliable, true)
      assert.equal(state.events.filter(event => event.key.startsWith('live:')).length, 0)
      assert.equal(state.events.length, 3)
      const run = projectTrajectory(state.events).records[0]
      assert.deepEqual(run.children.map(child => child.key), ['h1', 'h2'])
      assert.equal(run.detail.task, start.task)
      assert.equal(run.startedAt, 1000)
    }
  })
}

test('previews strip Markdown and stay on one line', () => {
  assert.equal(previewText('# Title\n\n- **bold** `code`\n- [link](https://example.com)'), 'Title - bold code - link')
  assert.equal(previewText('x'.repeat(600)).length, 513)
  assert.equal(previewText('x'.repeat(600)).endsWith('…'), true)
})
