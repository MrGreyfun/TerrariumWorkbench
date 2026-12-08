import { reactive, watch } from 'vue'
import { request } from '../api/kt.js'
import { mergeToolMedia, snapshotToolResult, toolMediaSummary, toolResult, untagToolResult } from './toolMedia.js'

const encode = encodeURIComponent
const PREVIEW_LENGTH = 512
const PREVIEW_SOURCE = 2048
const PAGE_LIMIT = 200

function time(value) {
  if (typeof value === 'number') return value > 1e12 ? value : value * 1000
  return Date.parse(value || '') || 0
}

function text(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part?.text || part?.content || '').filter(Boolean).join('\n')
  return content == null ? '' : JSON.stringify(content)
}

function toolName(name) {
  return String(name || 'Tool').replace(/\[[\da-f]{6}\]$/i, '')
}

function usageOf(frame) {
  const usage = {}
  for (const [field, name] of [
    ['prompt_tokens', 'prompt'], ['completion_tokens', 'completion'], ['cached_tokens', 'cached'],
    ['reasoning_tokens', 'reasoning'], ['total_tokens', 'total'],
  ]) {
    if (Number.isFinite(frame[field])) usage[name] = frame[field]
  }
  return Object.keys(usage).length ? usage : null
}

function resultState(frame, failed) {
  const final = frame.final_state
  if (frame.interrupted || final === 'interrupted') return 'interrupted'
  if (frame.cancelled || final === 'cancelled') return 'cancelled'
  return failed ? 'failed' : 'done'
}

const turnOf = frame => frame.turn_index == null ? null : `${frame.turn_index}:${frame.branch_id ?? 0}`

/** One-line plain-text preview; the full value stays in the record detail. */
export function previewText(value, limit = PREVIEW_LENGTH) {
  const source = String(value ?? '').slice(0, PREVIEW_SOURCE)
  const plain = source
    .replace(/```\w*/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > limit ? `${plain.slice(0, limit).trimEnd()}…` : plain
}

/** Live frames wrap activities; persisted events store them as `activity:<name>`. */
export function eventType(frame) {
  const type = frame.type === 'activity' ? frame.activity_type : frame.type
  return typeof type === 'string' && type.startsWith('activity:') ? type.slice(9) : type
}

/**
 * Map one live frame or persisted event to the shape the projection reads.
 * Returns null for events that never become a record.
 */
export function normalizeEvent(frame, key, order = 0) {
  const type = eventType(frame)
  const base = {
    key, order, raw: frame, type,
    ts: time(frame.ts || frame.timestamp),
    turn: turnOf(frame),
    eventId: Number.isInteger(frame.event_id) ? frame.event_id : null,
  }
  switch (type) {
    case 'user_input':
    case 'user_message':
    case 'user_input_injected': {
      const parts = frame.content ?? frame.message?.content
      return {
        ...base, kind: 'user', injected: type === 'user_input_injected',
        id: String(frame.pending_id || frame.input_event_id || frame.metadata?.pending_id || frame.event_id || key),
        content: text(parts), parts,
      }
    }
    case 'processing_start':
      return { ...base, kind: 'start' }
    case 'processing_end':
      return { ...base, kind: 'end', awaitingBackground: Boolean(frame.awaiting_background) }
    case 'assistant_round_start':
      return { ...base, kind: 'call', callId: frame.event_id ?? null }
    case 'assistant_message': {
      const message = frame.message || {}
      return { ...base, kind: 'message', callId: frame.round_start_event_id ?? null, content: text(message.content) }
    }
    case 'text':
    case 'text_chunk':
    case 'assistant_text':
      return { ...base, kind: 'text', content: text(frame.content) }
    case 'tool_call':
      return {
        ...base, kind: 'tool_call', id: String(frame.call_id || frame.job_id || key),
        name: toolName(frame.name || frame.tool), args: frame.args ?? frame.tool_call_arguments ?? null,
        toolCallId: frame.tool_call_id || null,
      }
    case 'tool_start':
      return {
        ...base, kind: 'tool_call', id: String(frame.job_id || frame.call_id || key),
        name: toolName(frame.name || frame.tool || frame.tool_name), args: frame.args ?? null,
        toolCallId: frame.tool_call_id || null,
      }
    case 'tool_result':
    case 'tool_done':
    case 'tool_error': {
      const failed = type === 'tool_error' || Boolean(frame.error) || Boolean(frame.exit_code)
      return {
        ...base, kind: 'tool_result', id: String(frame.call_id || frame.job_id || key),
        name: frame.name ? toolName(frame.name) : null,
        ...toolResult(frame), exitCode: frame.exit_code ?? null,
        state: resultState(frame, failed),
      }
    }
    case 'token_usage':
      return { ...base, kind: 'usage', usage: usageOf(frame) }
    case 'cache_stats':
      return { ...base, kind: 'cache', read: frame.cache_read ?? null, write: frame.cache_write ?? null, ratio: frame.cache_hit_ratio ?? null }
    case 'turn_token_usage':
      return { ...base, kind: 'turn_usage', usage: usageOf(frame) }
    case 'processing_error':
      return { ...base, kind: 'error', errorType: frame.error_type || 'Error', error: text(frame.error || frame.detail || frame.content) }
    case 'context_cleared':
      return { ...base, kind: 'cleared', messages: frame.messages_cleared ?? 0 }
    case 'compact_decision':
      return {
        ...base, kind: 'compact', phase: 'decision', reason: frame.reason || '',
        tokensBefore: frame.tokens_before ?? null, tokensAfter: frame.tokens_after ?? null, skipped: Boolean(frame.skipped),
      }
    case 'compact_start':
      return { ...base, kind: 'compact', phase: 'start', round: frame.round || 0 }
    case 'compact_complete':
      return {
        ...base, kind: 'compact', phase: 'complete', round: frame.round || 0, summary: text(frame.summary),
        messagesCompacted: frame.messages_compacted ?? null, from: frame.replaced_from_event_id ?? null,
        to: frame.replaced_to_event_id ?? null, error: text(frame.error),
      }
    case 'compact_skipped':
      return { ...base, kind: 'compact', phase: 'skipped', round: frame.round || 0, reason: frame.reason || '' }
    case 'wire_inbound':
      return {
        ...base, kind: 'inbound', from: frame.from || '', to: frame.to || '',
        content: text(frame.content || frame.content_preview), deliveryId: frame.delivery_id || null,
        sourceEventType: frame.source_event_type || '',
      }
    case 'task_promoted':
      return { ...base, kind: 'promoted', jobId: String(frame.job_id || '') }
    case 'background_result':
      return { ...base, kind: 'background', jobId: String(frame.job_id || ''), jobKind: frame.kind || '', label: frame.label || '' }
    case 'subagent_call':
    case 'subagent_start':
      return {
        ...base, kind: 'subagent_call', jobId: String(frame.job_id || ''), name: frame.name || frame.subagent || '',
        task: text(frame.task), background: Boolean(frame.background), llmName: frame.llm_name || '', model: frame.model || '',
      }
    case 'subagent_result':
    case 'subagent_done':
    case 'subagent_error':
      return {
        ...base, kind: 'subagent_result', jobId: String(frame.job_id || ''), name: frame.name || frame.subagent || '',
        output: text(frame.output ?? frame.result), turns: frame.turns ?? null, duration: frame.duration ?? null,
        usage: usageOf(frame), error: text(frame.error), toolsUsed: frame.tools_used || [],
        state: resultState(frame, type === 'subagent_error' || frame.success === false),
      }
    case 'subagent_token_usage':
    case 'subagent_token_update':
      return { ...base, kind: 'subagent_token', jobId: String(frame.job_id || ''), name: frame.name || frame.subagent || '', usage: usageOf(frame) }
    case 'assistant_reasoning':
      return { ...base, kind: 'reasoning', content: text(frame.content ?? frame.reasoning_content ?? frame.reasoning_summary) }
    default:
      if (typeof type === 'string' && type.startsWith('subagent_tool')) {
        const tool = frame.tool_name || frame.tool || ''
        const detail = text(frame.detail)
        const prefix = `[${tool}] `
        // Startup adds one tool label after the sub-agent label. StreamOutput
        // removes only the latter; persisted metadata.detail has neither label.
        const labelled = frame.type === 'activity' || frame.type.startsWith('subagent_tool_')
        return {
          ...base, kind: 'subagent_tool', jobId: String(frame.job_id || ''), subagent: frame.subagent || '',
          // Outside a parent's stream this activity stands on its own as the run's tool activity.
          name: frame.subagent ? `${frame.subagent} tool activity` : '',
          tool, activity: (frame.activity || type.replace('subagent_', '')).replace(/^tool_/, ''),
          detail: labelled && tool && detail.startsWith(prefix) ? detail.slice(prefix.length) : detail,
        }
      }
      return null
  }
}

function argsText(args) {
  if (args == null) return ''
  return typeof args === 'string' ? args : JSON.stringify(args)
}

/** A history page keeps only a bounded preview of a large record behind a detail reference. */
const bounded = event => Boolean(event.raw?._history_detail) && !event.raw._history_full

/** Lower-cased text of one record for the ledger search. */
export function searchText(record) {
  const detail = record.detail || {}
  const searchableDetail = record.kind === 'tool'
    ? [argsText(detail.args), detail.output, detail.error, detail.canvasPreview?.file_path,
        ...(detail.media || []).flatMap(item => [item.kind, item.name, item.path, item.content])].join('\n')
    : JSON.stringify(detail)
  return [record.title, record.text, record.result, searchableDetail].join('\n').toLowerCase()
}

const laneOf = kind => (kind === 'assistant' ? 1 : ['tool', 'subagent', 'job'].includes(kind) ? 2 : 0)
const failed = record => ['failed', 'interrupted', 'cancelled'].includes(record.state) || record.kind === 'error'

/**
 * Project the records onto the three-lane overview: equal-width blocks in
 * record order, or recorded start and end times when every record has one.
 */
export function timelineModel(sections, mode = 'sequence') {
  const records = sections.flatMap(section => section.records)
  if (!records.length) return null
  const spans = []
  const boundaries = []
  if (mode === 'duration' && records.every(record => record.startedAt != null)) {
    const start = Math.min(...records.map(record => record.startedAt))
    const end = Math.max(...records.map(record => record.endedAt ?? record.startedAt))
    for (const section of sections) {
      if (section.turn !== null && section.records.length) boundaries.push({ id: section.id, time: section.records[0].startedAt })
    }
    for (const record of records) {
      spans.push({
        id: record.id, kind: record.kind, lane: laneOf(record.kind), error: failed(record),
        start: record.startedAt, end: Math.max(record.startedAt, record.endedAt ?? record.startedAt),
      })
    }
    return { start, end: Math.max(end, start + 1), spans, boundaries }
  }
  let index = 0
  for (const section of sections) {
    if (section.turn !== null && section.records.length) boundaries.push({ id: section.id, time: index })
    for (const record of section.records) {
      spans.push({ id: record.id, kind: record.kind, lane: laneOf(record.kind), error: failed(record), start: index, end: index + 1 })
      index += 1
    }
  }
  return { start: 0, end: index, spans, boundaries }
}

/**
 * Ids of the records whose span lies inside the selected interval. A span
 * that only touches an edge is outside; an instant is inside when it falls
 * on the interval or one of its edges.
 */
export function timelineFocus(model, range) {
  if (!model || !range) return null
  return new Set(model.spans.filter(span => (
    (span.start < range.end && span.end > range.start)
    || (span.start === span.end && span.start >= range.start && span.start <= range.end)
  )).map(span => span.id))
}

/**
 * Fold normalized events into turn sections of records.
 * Each model call is a group inside its turn; tools, sub-agents and context
 * changes become records in event order.
 */
export function projectTrajectory(events) {
  const sections = []
  const turns = new Map()
  const records = []
  const promoted = new Set()
  const byId = new Map()

  function sectionFor(turn) {
    if (turn === null) return loose
    let section = turns.get(turn)
    if (!section) {
      section = { id: `turn:${turn}`, turn, index: Number(turn.split(':')[0]), records: [], calls: [], usage: null, startedAt: null, endedAt: null }
      turns.set(turn, section)
      sections.push(section)
    }
    return section
  }

  function openCall(section, startedAt) {
    const state = section.callState || (section.callState = { index: 0, current: null, closed: true })
    state.index += 1
    state.current = { index: state.index, startedAt, endedAt: null, usage: null, cache: null, assistant: null, text: '' }
    state.closed = false
    section.calls.push(state.current)
    return state.current
  }

  function currentCall(section, startedAt) {
    const state = section.callState || (section.callState = { index: 0, current: null, closed: true })
    return state.closed || !state.current ? openCall(section, startedAt) : state.current
  }

  function add(section, record, event) {
    record.sectionId = section.id
    record.turn = section.turn
    record.keys = [event.key]
    record.eventId = event.eventId
    record.startedAt = event.ts
    record.endedAt = null
    record.context = 'in'
    record.truncated = bounded(event)
    section.records.push(record)
    records.push(record)
    return record
  }

  function note(record, event) {
    if (!record.keys.includes(event.key)) record.keys.push(event.key)
    if (bounded(event)) record.truncated = true
  }

  function assistantRecord(section, call, event) {
    if (call.assistant) return call.assistant
    const record = add(section, {
      id: `assistant:${section.id}:${call.index}`, kind: 'assistant', call: call.index,
      title: 'Assistant', state: 'done', text: '', detail: { content: '', thinking: '' }, usage: null,
    }, event)
    call.assistant = record
    return record
  }

  function toolRecord(section, event) {
    const id = `tool:${event.id}`
    let record = byId.get(id)
    if (!record) {
      const call = currentCall(section, event.ts)
      record = add(section, {
        id, kind: 'tool', call: call.index, jobId: event.id, title: event.name || 'Tool', state: 'running',
        text: '', result: '', usage: null, detail: { name: event.name || 'Tool', args: event.args, output: '', error: '', exitCode: null, media: [] },
      }, event)
      byId.set(id, record)
    } else {
      note(record, event)
    }
    return record
  }

  function subagentRecord(section, event) {
    const id = `subagent:${event.jobId || event.key}`
    let record = byId.get(id)
    if (!record) {
      record = add(section, {
        id, kind: 'subagent', call: null, jobId: event.jobId, title: event.name || 'Sub-agent', state: 'running',
        text: '', result: '', usage: null, children: [],
        detail: { name: event.name || '', task: '', output: '', error: '', turns: null, duration: null, background: false, llmName: '', model: '' },
      }, event)
      byId.set(id, record)
    } else {
      note(record, event)
    }
    return record
  }

  const loose = { id: 'between', turn: null, index: null, records: [], calls: [], usage: null, startedAt: null, endedAt: null }

  for (const event of events) {
    const section = sectionFor(event.turn)
    switch (event.kind) {
      case 'user': {
        const id = `user:${event.id}`
        const existing = byId.get(id)
        if (existing) { note(existing, event); break }
        const record = add(section, {
          id, kind: 'user', call: null, title: event.injected ? 'Injected input' : 'You', state: 'done',
          text: previewText(event.content), usage: null, detail: { content: event.content, parts: event.parts },
        }, event)
        byId.set(id, record)
        break
      }
      case 'start':
        section.startedAt = section.startedAt ?? event.ts
        break
      case 'end':
        section.endedAt = event.ts
        break
      case 'call':
        openCall(section, event.ts)
        break
      case 'message': {
        const call = currentCall(section, event.ts)
        if (event.content) {
          const record = assistantRecord(section, call, event)
          call.text = event.content
          record.detail.content = event.content
          note(record, event)
        }
        break
      }
      case 'text': {
        if (!event.content) break
        const call = currentCall(section, event.ts)
        const record = assistantRecord(section, call, event)
        call.text += event.content
        record.detail.content = call.text
        note(record, event)
        break
      }
      case 'reasoning': {
        if (!event.content) break
        const call = currentCall(section, event.ts)
        const record = assistantRecord(section, call, event)
        record.detail.thinking += record.detail.thinking ? `\n\n${event.content}` : event.content
        note(record, event)
        break
      }
      case 'usage': {
        const call = currentCall(section, event.ts)
        call.usage = event.usage
        call.endedAt = event.ts
        if (section.callState) section.callState.closed = true
        break
      }
      case 'cache': {
        const call = section.callState?.current
        if (call) call.cache = { read: event.read, write: event.write, ratio: event.ratio }
        break
      }
      case 'turn_usage':
        section.usage = event.usage
        break
      case 'tool_call': {
        const record = toolRecord(section, event)
        record.detail.name = event.name || record.detail.name
        record.title = record.detail.name
        record.detail.args = event.args
        record.detail.toolCallId = event.toolCallId
        record.detail.argsTruncated = bounded(event)
        break
      }
      case 'tool_result': {
        const record = toolRecord(section, event)
        const sameState = record.state === event.state
        record.state = event.state
        record.endedAt = event.ts
        record.detail.output = event.output || (sameState ? record.detail.output : '')
        record.detail.error = event.error
        record.detail.exitCode = event.exitCode
        record.detail.canvasPreview = event.canvasPreview || record.detail.canvasPreview
        record.detail.media = mergeToolMedia(sameState ? record.detail.media : [], event.media)
        record.detail.resultTruncated = bounded(event)
        if (event.name && record.detail.name === 'Tool') { record.detail.name = event.name; record.title = event.name }
        break
      }
      case 'subagent_call': {
        const record = subagentRecord(section, event)
        record.title = event.name || record.title
        Object.assign(record.detail, { name: event.name || record.detail.name, task: event.task, background: event.background, llmName: event.llmName, model: event.model })
        break
      }
      case 'subagent_result': {
        const record = subagentRecord(section, event)
        record.state = event.state
        record.endedAt = event.ts
        Object.assign(record.detail, { output: event.output, error: event.error, turns: event.turns, duration: event.duration, toolsUsed: event.toolsUsed })
        if (event.usage) record.usage = event.usage
        break
      }
      case 'subagent_token': {
        const record = subagentRecord(section, event)
        if (event.usage) record.usage = event.usage
        break
      }
      case 'subagent_tool': {
        const record = subagentRecord(section, event)
        record.children.push({ key: event.key, tool: event.tool, activity: event.activity, detail: event.detail, ts: event.ts })
        break
      }
      case 'error':
        add(section, {
          id: `error:${event.key}`, kind: 'error', call: null, title: event.errorType, state: 'failed',
          text: previewText(event.error), usage: null, detail: { errorType: event.errorType, error: event.error },
        }, event)
        break
      case 'cleared':
        add(section, {
          id: `context:${event.key}`, kind: 'context', call: null, title: 'Context cleared', state: 'done',
          text: `${event.messages} messages removed from context`, usage: null, detail: { messages: event.messages },
        }, event)
        break
      case 'compact': {
        const title = { decision: 'Compaction decision', start: 'Compacting', complete: 'Context compacted', skipped: 'Compaction skipped' }[event.phase]
        const summary = event.phase === 'complete' ? event.summary : ''
        add(section, {
          id: `context:${event.key}`, kind: 'context', call: null, title, state: event.phase === 'start' ? 'running' : event.phase === 'skipped' ? 'failed' : 'done',
          text: previewText(summary || event.reason || title), usage: null,
          detail: { ...event, raw: undefined },
        }, event)
        break
      }
      case 'inbound':
        add(section, {
          id: `inbound:${event.deliveryId || event.key}`, kind: 'inbound', call: null,
          title: event.sourceEventType === 'group_send' ? 'Direct message' : 'Output handoff', state: 'done',
          text: previewText(event.content), usage: null,
          detail: { from: event.from, to: event.to, content: event.content, sourceEventType: event.sourceEventType, deliveryId: event.deliveryId },
        }, event)
        break
      case 'promoted':
        if (event.jobId) promoted.add(event.jobId)
        add(section, {
          id: `job:${event.key}`, kind: 'job', call: null, title: 'Moved to background', state: 'done',
          text: event.jobId, usage: null, detail: { jobId: event.jobId },
        }, event)
        break
      case 'background':
        add(section, {
          id: `job:${event.key}`, kind: 'job', call: null, title: 'Background result delivered', state: 'done',
          text: event.label || event.jobId, usage: null, detail: { jobId: event.jobId, kind: event.jobKind, label: event.label },
        }, event)
        break
      default:
        break
    }
  }

  if (loose.records.length) sections.push(loose)

  // Text previews, durations, and the drop of assistant rows that carry no text.
  for (const section of sections) {
    for (const call of section.calls) {
      const record = call.assistant
      if (!record) continue
      if (!call.text) {
        section.records.splice(section.records.indexOf(record), 1)
        records.splice(records.indexOf(record), 1)
        call.assistant = null
        continue
      }
      record.text = previewText(call.text)
      record.usage = call.usage
      record.endedAt = call.endedAt
    }
    for (const record of section.records) {
      if (record.kind === 'tool') {
        record.text = [record.detail.name, previewText(argsText(record.detail.args), 160)].filter(Boolean).join(' · ')
        const output = previewText(record.detail.error || record.detail.output, 160)
        record.result = record.state === 'running' ? '' : [output, toolMediaSummary(record.detail.media)].filter(Boolean).join(' · ')
      } else if (record.kind === 'subagent') {
        record.text = [record.detail.name, previewText(record.detail.task, 160)].filter(Boolean).join(' · ')
        const output = record.detail.error || record.detail.output
        record.result = record.state === 'running' ? '' : previewText(output, 160)
        record.usage = record.usage || null
      }
      record.durationMs = record.endedAt != null && record.startedAt != null ? Math.max(0, record.endedAt - record.startedAt) : null
    }
  }

  // Context membership: a clear empties everything before it; a compaction replaces its event range.
  // Context markers describe the change itself, so they keep no membership.
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (record.kind !== 'context') continue
    if (record.title === 'Context cleared') {
      for (const earlier of records.slice(0, index)) if (earlier.kind !== 'context' && earlier.context === 'in') earlier.context = 'cleared'
    } else if (record.detail.phase === 'complete' && record.detail.from != null && record.detail.to != null) {
      for (const earlier of records.slice(0, index)) {
        if (earlier.kind === 'context' || earlier.eventId == null || earlier.context !== 'in') continue
        if (earlier.eventId >= record.detail.from && earlier.eventId <= record.detail.to) earlier.context = 'compacted'
        else if (earlier.eventId < record.detail.from) earlier.context = 'unknown'
      }
    }
  }

  return { sections, records, promoted }
}

export function snapshotEvents(messages) {
  const events = []
  for (const [index, item] of messages.entries()) {
    const key = item._history_key || `snapshot:${index}`
    const base = { ...item, _history_key: key, _snapshot_key: key }
    if (item.role === 'user') events.push({ ...base, type: 'user_input', pending_id: item._history_key || `snapshot:${index}`, content: item.content })
    if (item.role === 'assistant' && item.content) events.push({ ...base, type: 'text', content: item.content })
    for (const call of item.tool_calls || []) {
      events.push({ ...base, _history_key: `${key}:tool:${call.id}`, type: 'tool_call', call_id: call.id, name: call.function?.name || call.name, args: call.function?.arguments ?? call.arguments })
    }
    if (item.role === 'tool') events.push(snapshotToolResult(base))
  }
  return events
}

// Tools have one call/result pair per id. Sub-agent phases are independent: a token
// update or tool activity cannot stand in for the task and timestamp of its start.
function lifecycleOf(event) {
  if (event.kind === 'tool_call' || event.kind === 'tool_result') return `tool:${event.id}`
  if (event.kind.startsWith('subagent_') && event.jobId) return `${event.kind}:${event.jobId}`
  return null
}

// Repeating activities need payload matching as well as a phase/job match. The
// two output sinks stamp times independently, so timestamps alone are not ids.
function activityOf(event) {
  if (event.kind === 'subagent_token') return JSON.stringify([event.jobId, event.usage])
  if (event.kind === 'subagent_tool') return JSON.stringify([event.jobId, event.tool, event.activity, event.detail])
  return null
}

// There is no shared activity id between the two sinks. Only a complete history
// and a live sequence anchored at this run's start can establish occurrence order.
// A copy is removed only when its position is the same in the earliest AND latest
// possible subsequence alignment. Repeated payloads without enough anchors stay.
function subagentCopies(history, observations, complete) {
  const copies = new Set()
  if (!complete) return copies
  const jobs = new Set(observations.filter(item => item.event.kind === 'subagent_call').map(item => item.event.jobId))
  for (const jobId of jobs) {
    const observed = observations.filter(item => item.event.jobId === jobId)
    const start = observed.findIndex(item => item.event.kind === 'subagent_call')
    const connection = observed[start].connection
    const boundary = observed.findIndex((item, index) => index > start && item.connection !== connection)
    const live = observed.slice(start, boundary < 0 ? undefined : boundary)
    const stored = history.filter(event => event.jobId === jobId && lifecycleOf(event))
      .sort((left, right) => (left.eventId != null && right.eventId != null
        ? left.eventId - right.eventId : left.ts - right.ts || left.order - right.order))
    const confirmed = new Map(live.filter(item => item.historyKey).map(item => [item.historyKey, `matched:${item.historyKey}`]))
    const signature = event => activityOf(event) || lifecycleOf(event)
    const storedKeys = stored.map(event => confirmed.get(event.key) || signature(event))
    const liveKeys = live.map(item => item.historyKey ? `matched:${item.historyKey}` : signature(item.event))
    const earliest = []
    let cursor = 0
    for (const key of liveKeys) {
      while (cursor < storedKeys.length && storedKeys[cursor] !== key) cursor++
      if (cursor === storedKeys.length) break // The remaining live suffix is not persisted yet.
      earliest.push(cursor++)
    }
    cursor = storedKeys.length - 1
    const latest = []
    for (let index = earliest.length - 1; index >= 0; index--) {
      while (cursor >= 0 && storedKeys[cursor] !== liveKeys[index]) cursor--
      latest[index] = cursor--
    }
    for (let index = 0; index < earliest.length; index++) {
      if (earliest[index] !== latest[index]) continue
      const item = live[index]
      item.historyKey = stored[earliest[index]].key
      copies.add(item.event.key)
    }
  }
  return copies
}

/**
 * Raw event log per Creature. Live frames are appended as they arrive and
 * history pages are merged by their persisted key, so the trajectory can be
 * projected without the chat's merged messages.
 */
export function createTrajectory(graph) {
  const states = reactive(new Map())
  const subagentStates = reactive(new Map())
  const seen = new Map()
  const observations = new Map()
  let counter = 0

  function forNode(key) {
    if (!states.has(key)) {
      states.set(key, {
        events: [], loaded: false, loading: false, older: false, error: '', history: null, snapshot: false,
        prompt: null, promptError: '', historyComplete: false, historyReliable: true,
        historyKeys: new Set(), historyUnavailable: new Set(),
      })
      seen.set(key, new Set())
      observations.set(key, [])
    }
    return states.get(key)
  }

  function insert(state, keys, event) {
    state.events.push(event)
    keys.add(event.key)
    const last = state.events.at(-2)
    if (last && (last.ts > event.ts || (last.ts === event.ts && last.order > event.order))) {
      state.events.sort((left, right) => left.ts - right.ts || left.order - right.order)
    }
  }

  function record(key, frame, connection = 0) {
    const state = forNode(key)
    const keys = seen.get(key)
    if (frame.id != null) {
      // A frame id numbers the frames of one connection, so a new connection numbers its own from the start.
      const liveKey = `live:${connection}:${frame.id}`
      if (keys.has(liveKey)) return
      keys.add(liveKey)
    }
    const event = normalizeEvent(frame, `live:${++counter}`, counter)
    if (event) {
      insert(state, keys, event)
      if (event.jobId && event.kind.startsWith('subagent_')) observations.get(key).push({ event, connection, historyKey: null })
    }
    // The prompt can change with the topology, so it is read again after a turn that showed it.
    if (state.prompt && eventType(frame) === 'processing_end') void loadPrompt(key)
  }

  function merge(state, keys, frames, older, observed) {
    const fresh = []
    for (const frame of frames) {
      const key = frame._history_key || `history:${frame.event_id}`
      if (keys.has(key)) continue
      const event = normalizeEvent(frame, key, frame.event_id ?? 0)
      if (!event) continue
      keys.add(key)
      fresh.push(event)
    }
    const history = [...state.events.filter(event => !event.key.startsWith('live:')), ...fresh]
    const tailNewest = fresh.reduce((latest, event) => Math.max(latest, event.ts), -Infinity)
    const newest = history.reduce((latest, event) => Math.max(latest, event.ts), -Infinity)
    const covered = new Set(history.filter(event => !activityOf(event)).map(lifecycleOf).filter(Boolean))
    const replaced = subagentCopies(history.filter(event => state.historyKeys.has(event.key)), observed, state.historyComplete && state.historyReliable)
    // Sink write time is not run start time. Keep the start this client observed,
    // even when an affinity write timestamps the persisted start much later.
    let startChanged = false
    for (const event of history) {
      if (event.kind !== 'subagent_call') continue
      const start = observed.find(item => item.event.kind === 'subagent_call' && item.event.jobId === event.jobId)?.event
      if (start) {
        startChanged ||= event.ts !== start.ts
        event.ts = start.ts
        event.task ||= start.task
      }
    }
    const kept = state.events.filter(event => {
      if (!event.key.startsWith('live:')) return true
      const lifecycle = lifecycleOf(event)
      if (lifecycle?.startsWith('tool:') && event.ts > newest) return true
      if (lifecycle) return activityOf(event) ? !replaced.has(event.key) : !covered.has(lifecycle)
      // Text is coalesced by the runtime; keep its existing tail replacement rule.
      return older || event.ts > tailNewest
    })
    if (kept.length !== state.events.length) {
      const previews = new Map(history.filter(event => event.kind === 'tool_result' && bounded(event)).map(event => [event.id, event]))
      const retained = new Set(kept)
      for (const event of state.events) {
        if (retained.has(event)) continue
        keys.delete(event.key)
        const preview = event.kind === 'tool_result' && previews.get(event.id)
        if (preview) {
          preview.media = mergeToolMedia(event.media, preview.media)
          preview.canvasPreview ||= event.canvasPreview
          preview.output ||= event.output
        }
      }
      state.events = kept
    }
    for (const event of fresh) insert(state, keys, event)
    if (startChanged) state.events.sort((left, right) => left.ts - right.ts || left.order - right.order)
    return fresh.length
  }

  function resetHistory(state, keys, observed) {
    const live = state.events.filter(event => event.key.startsWith('live:'))
    const retained = new Set(live.map(event => event.key))
    for (const event of state.events) if (!retained.has(event.key)) keys.delete(event.key)
    for (const item of observed) {
      item.historyKey = null
      if (!retained.has(item.event.key)) {
        live.push(item.event)
        keys.add(item.event.key)
      }
    }
    state.events = live.sort((left, right) => left.ts - right.ts || left.order - right.order)
    state.history = null
    state.historyKeys.clear()
    state.historyUnavailable.clear()
    state.historyComplete = false
    state.historyReliable = true
  }

  async function load(key, current = graph.value, older = false) {
    if (!current) return false
    const state = forNode(key)
    // A refresh cannot certify continuity while an older cursor request is in flight.
    if (state.loading || state.older) return false
    if (older) state.older = true
    else state.loading = true
    const query = new URLSearchParams({ limit: String(PAGE_LIMIT) })
    if (older && state.history?.before) {
      query.set('before', state.history.before)
      query.set('history_id', state.history.history_id)
      query.set('stream', state.history.stream)
    }
    try {
      const page = await request(`/api/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/history?${query}`)
      if (page.history_page.reset_required) {
        resetHistory(state, seen.get(key), observations.get(key))
        if (!older) throw new Error('The history changed while it was being read. Please reload it.')
        state.older = false
        return await load(key, current)
      }
      const stamp = event => ({ ...event, _history_id: page.history_page.history_id, _history_stream: page.history_page.stream })
      const snapshot = page.history_page.stream === 'snapshot'
      const frames = snapshot ? snapshotEvents((page.messages || []).map(stamp)) : (page.events || []).map(stamp)
      const changed = state.history?.history_id !== page.history_page.history_id
      if (changed && state.history) resetHistory(state, seen.get(key), observations.get(key))
      const frameKey = frame => frame._history_key || `history:${frame.event_id}`
      const overlaps = frames.some(frame => state.historyKeys.has(frameKey(frame)))
      const gap = !older && page.history_page.has_older && !overlaps
      if (changed || gap) {
        state.historyComplete = false
        state.historyReliable = true
        state.historyKeys.clear()
        state.historyUnavailable.clear()
      }
      for (const frame of frames) {
        const ref = frameKey(frame)
        state.historyKeys.add(ref)
        if (frame._history_unavailable) state.historyUnavailable.add(ref)
        else state.historyUnavailable.delete(ref)
      }
      state.historyReliable = state.historyUnavailable.size === 0
      if (!state.historyReliable) {
        state.historyComplete = false
        // Read failures invalidate occurrence proofs, including earlier activity
        // anchors. Restore observed copies before merging the incomplete page;
        // stable start/result identities and their evidence are left intact.
        for (const item of observations.get(key)) {
          if (!activityOf(item.event)) continue
          item.historyKey = null
          if (!seen.get(key).has(item.event.key)) insert(state, seen.get(key), item.event)
        }
      } else if (page.history_page.has_older === false) state.historyComplete = true
      merge(state, seen.get(key), frames, older, observations.get(key))
      if (older || changed || gap) state.history = page.history_page
      state.snapshot = snapshot
      state.loaded = true
      state.error = ''
      return true
    } catch (error) {
      state.error = error.message
      return false
    } finally {
      state.loading = false
      state.older = false
    }
  }

  /** Replace bounded previews with the full record behind a history detail reference. */
  async function loadDetail(key, recordId, current = graph.value) {
    if (!current) return false
    const state = forNode(key)
    const keys = seen.get(key)
    const record = projectTrajectory(state.events).records.find(row => row.id === recordId)
    if (!record) return false
    const wanted = state.events.filter(event => record.keys.includes(event.key) && event.raw?._history_detail && !event.raw._history_full)
    let loaded = false
    for (const event of wanted) {
      const query = new URLSearchParams({ stream: event.raw._history_stream, ref: event.raw._history_detail, history_id: event.raw._history_id })
      try {
        const { record: full } = await request(`/api/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/history/detail?${query}`)
        const source = event.raw._history_stream === 'snapshot'
          ? snapshotEvents([{ ...full, _history_key: event.raw._snapshot_key }]).find(frame => frame._history_key === event.key)
          : full
        const restored = source && normalizeEvent({
          ...source, ts: source.ts ?? source.timestamp ?? event.raw.ts ?? event.raw.timestamp,
          _history_key: event.key, _history_full: true,
        }, event.key, event.order)
        if (restored) {
          if (restored.kind === 'tool_result') restored.media = mergeToolMedia(event.media, restored.media)
          Object.assign(event, restored)
          keys.add(event.key)
          loaded = true
        }
      } catch (error) {
        state.error = error.message
      }
    }
    return loaded
  }

  /** The Creature's current system prompt, split by the adapter into the parts KT builds it from. */
  async function loadPrompt(key, current = graph.value) {
    if (!current || !key.startsWith('creature:')) return null
    const state = forNode(key)
    try {
      state.prompt = await request(`/api/workbench/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/system-prompt`)
      state.promptError = ''
    } catch (error) {
      state.promptError = error.message
    }
    return state.prompt
  }

  // Adding or removing a Creature or Channel rewrites the graph block of every prompt already on screen.
  // The runtime writes that block a moment after the change, so the read waits for it.
  const topology = () => (graph.value
    ? [...graph.value.creatures.map(item => item.creature_id), ...graph.value.channels.map(item => item.name)].join('|')
    : '')
  watch(topology, () => {
    setTimeout(() => {
      for (const [key, state] of states) if (state.prompt) void loadPrompt(key)
    }, 500)
  })

  function clear() {
    states.clear()
    seen.clear()
    observations.clear()
    subagentStates.clear()
  }

  /**
   * A sub-agent run has no event stream of its own: its trajectory is the
   * message list plus the tool activity its parent recorded for the run.
   */
  function forSubagent(key, jobId, messages = [], state = 'running') {
    const id = `subagent:${key}:${jobId}`
    if (!subagentStates.has(id)) {
      subagentStates.set(id, { events: [], loaded: true, loading: false, older: false, error: '', history: null, snapshot: true })
    }
    const parent = states.get(key)
    const tools = (parent?.events || [])
      .filter(event => event.kind === 'subagent_tool' && event.jobId === jobId)
      .map(event => ({ ...event.raw, _history_key: event.key }))
    const frames = [...snapshotEvents(messages.map(untagToolResult)), ...tools]
    if (!['running', 'pending'].includes(state)) {
      // Close the activity record with the run's own outcome; it carries no output of its own.
      frames.push({ type: 'subagent_result', job_id: jobId, output: '', success: state === 'done', final_state: state === 'done' ? '' : state, ts: frames.at(-1)?.timestamp || 0 })
    }
    const state_ = subagentStates.get(id)
    state_.events = frames.map((frame, index) => normalizeEvent(frame, frame._history_key, index)).filter(Boolean)
    return state_
  }

  return { forNode, record, load, loadDetail, loadPrompt, forSubagent, clear }
}
