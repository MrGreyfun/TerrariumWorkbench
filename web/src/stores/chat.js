import { reactive, watch } from 'vue'
import { request, requestChatHistory, requestMessageQueue, socketUrl } from '../api/kt.js'
import { boundedRatio, recordChatStats } from './chatStats.js'
import { imageDraftFromMessage, imageMessageParts, messageImages } from './chatImages.js'
import { clientHello, createChatUi } from './chatUi.js'
import { applyWidgetFrame, isToastOnly, isWaitingPrompt, isWidgetFrame, mergeWidget, widgetEventId } from './chatWidgets.js'
import { createWidgetHistory, reconcileWaits, updateWait } from './widgetHistory.js'
import { preferences } from './preferences.js'
import { mergeToolMedia, snapshotToolResult, toolOutputText, toolResult, untagToolResult } from './toolMedia.js'

export const creatureKey = id => `creature:${id}`
export const channelKey = name => `channel:${name}`
const encode = encodeURIComponent
const channelUser = 'human'
const turnKey = frame => frame.turn_index == null ? null : `${frame.turn_index}:${frame.branch_id ?? 0}`
// A page holds a bounded number of events, which can be only a few messages, so a chat opens on this many messages.
const INITIAL_MESSAGES = 20
const INITIAL_PAGES = 25
const JOBS_INTERVAL = 3000
const RESULT_PREVIEW = 300
const visibleMessages = messages => messages.filter(row => row.role !== 'tool' && !isToastOnly(row)).length
// Live frames wrap activities; persisted events store them as `activity:<name>`.
const kindOf = frame => {
  const type = frame.type === 'activity' ? frame.activity_type : frame.type
  return typeof type === 'string' && type.startsWith('activity:') ? type.slice(9) : type
}
const clip = (value, limit = RESULT_PREVIEW) => {
  const plain = String(value ?? '').replace(/\s+/g, ' ').trim()
  return plain.length > limit ? `${plain.slice(0, limit).trimEnd()}…` : plain
}

function text(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part?.text || part?.content || '').filter(Boolean).join('\n')
  return content == null ? '' : JSON.stringify(content)
}

function time(value) {
  if (typeof value === 'number') return value > 1e12 ? value : value * 1000
  return Date.parse(value || '') || 0
}

export function mergeMessage(messages, message) {
  const existing = messages.find(row => row.id === message.id || (
    message.role === 'context' && row.role === 'context' && row.kind === message.kind
    && (message.kind !== 'compacted' || row.round === message.round)
    && row.content === message.content && Math.abs(row.at - message.at) < 1000
  ))
  if (existing) {
    if (message.kind === 'assistant-image') {
      existing.imageHistoryKey ||= message.imageHistoryKey
      if (message.images.length) existing.images = message.images
      existing.detail = existing.images.length ? null : message.detail || existing.detail
      if (message.detail) {
        existing.historyId = message.historyId
        existing.stream = message.stream
      }
      return existing
    }
    if (message.role === 'prompt' || message.role === 'widget') {
      return mergeWidget(existing, message)
    }
    if (message.role === 'tool') {
      const details = { ...existing.details, ...message.details }
      if (existing.fullArgs) delete details.args
      if (existing.fullResult) delete details.result
      Object.assign(existing, {
        ...message, details,
        by: message.by === 'Tool' ? existing.by : message.by,
        jobId: message.jobId ?? existing.jobId,
        startedInBackground: message.startedInBackground || existing.startedInBackground,
        turn: message.state === 'running' ? message.turn || existing.turn : existing.turn || message.turn,
        args: existing.fullArgs ? existing.args : message.args ?? existing.args,
        content: existing.fullResult || message.state === 'running' ? existing.content : message.content,
        state: existing.state !== 'running' && message.state === 'running' ? existing.state : message.state,
        canvasPreview: message.canvasPreview || existing.canvasPreview,
        media: mergeToolMedia(existing.media, message.media),
        exitCode: message.exitCode ?? existing.exitCode,
        at: Math.min(existing.at || message.at, message.at || existing.at),
      })
      return existing
    }
    Object.assign(existing, {
      ...message,
      content: existing.fullResult || existing.content.startsWith(message.content) ? existing.content : message.content,
      at: existing.at || message.at,
      ...(message.role === 'user' ? {
        images: message.images?.length ? message.images : existing.images,
        detail: existing.fullResult ? null : message.detail || existing.detail,
      } : {}),
    })
    return existing
  }
  messages.push(message)
  return messages.at(-1)
}

function toolMessage(frame) {
  const type = frame.type === 'activity' ? frame.activity_type : frame.type
  if (!['tool_start', 'tool_call', 'tool_done', 'tool_result', 'tool_error'].includes(type)) return null
  const starting = ['tool_start', 'tool_call'].includes(type)
  const call = frame.call_id || frame.job_id || frame._history_key || frame.id
  const name = (frame.name || frame.tool || 'Tool').replace(/\[[\da-f]{6}\]$/i, '')
  const failed = type === 'tool_error' || Boolean(frame.error) || Boolean(frame.exit_code)
  const interrupted = frame.interrupted || frame.cancelled || ['interrupted', 'cancelled'].includes(frame.final_state)
  const result = toolResult(frame)
  const details = {}
  if (frame._history_detail) details[starting ? 'args' : 'result'] = {
    ref: frame._history_detail, historyId: frame._history_id, stream: frame._history_stream,
  }
  return {
    id: `tool:${call}`, role: 'tool', by: name, turn: turnKey(frame),
    jobId: frame.call_id || frame.job_id || null, startedInBackground: Boolean(frame.background),
    args: frame.args, content: starting ? '' : toolOutputText(result),
    canvasPreview: result.canvasPreview, media: result.media,
    state: starting ? 'running' : interrupted ? 'interrupted' : failed ? 'failed' : 'done',
    exitCode: frame.exit_code, details, at: time(frame.ts || frame.timestamp),
  }
}

function contextMessage(frame) {
  const at = time(frame.ts || frame.timestamp)
  return {
    id: `context:${at}`, role: 'context', kind: 'cleared', by: 'Context cleared', at,
    content: `${frame.messages_cleared ?? 0} messages removed from this Creature’s context. Chat history is preserved.`,
  }
}

// Compaction leaves one faint line; the summary itself belongs to the trajectory.
function compactMessage(frame) {
  const at = time(frame.ts || frame.timestamp)
  return {
    id: `context:compact:${frame.event_id || frame._history_key || frame.id || frame.round || at}`,
    role: 'context', kind: 'compacted', by: 'Context compacted', content: '', round: frame.round ?? null, at,
  }
}

// A tool call or sub-agent run the runtime no longer lists has lost its result for good: a restart
// killed it, or it ended while the page was away. No frame will ever close its row. `known` limits
// the pass to the jobs that were already running when the list was asked for.
function settleOrphans(chat, jobs, known = null) {
  const running = new Set(jobs.map(job => job.job_id))
  const gone = row => row.state === 'running' && row.jobId && !running.has(row.jobId) && (!known || known.has(row.jobId))
  const ended = new Set(chat.messages.filter(row => row.role === 'subagent' && row.phase === 'result').map(row => row.jobId))
  for (const row of chat.messages) {
    if (row.role === 'tool' && gone(row)) row.state = 'interrupted'
    else if (row.role === 'subagent' && row.phase === 'start' && gone(row) && !ended.has(row.jobId)) row.state = 'interrupted'
  }
  for (const run of chat.subagentRuns.values()) if (gone(run)) run.state = 'interrupted'
}

// A sub-agent run is two rows in its parent's chat: the task it started with and the result it came back with.
function subagentMessage(frame) {
  const type = kindOf(frame)
  const jobId = frame.job_id || frame._history_key || frame.id
  const by = frame.name || frame.subagent || 'Sub-agent'
  const at = time(frame.ts || frame.timestamp)
  if (['subagent_call', 'subagent_start'].includes(type)) {
    return {
      id: `subagent:${jobId}:start`, role: 'subagent', phase: 'start', by, jobId, at,
      content: clip(frame.task), background: Boolean(frame.background), state: 'running',
    }
  }
  if (!['subagent_result', 'subagent_done', 'subagent_error'].includes(type)) return null
  const interrupted = frame.interrupted || frame.cancelled || ['interrupted', 'cancelled'].includes(frame.final_state)
  const failed = type === 'subagent_error' || frame.success === false || Boolean(frame.error)
  return {
    id: `subagent:${jobId}:result`, role: 'subagent', phase: 'result', by, jobId, at,
    content: clip(frame.output ?? frame.result ?? frame.error), state: interrupted ? 'interrupted' : failed ? 'failed' : 'done',
    turns: frame.turns ?? null, duration: frame.duration ?? null,
  }
}

// Promotion and delivery flags on the tool block that owns the job.
function markBackground(messages, frame) {
  const row = messages.find(item => item.id === `tool:${frame.job_id}`)
  if (!row) return
  if (kindOf(frame) === 'task_promoted') row.promoted = true
  else row.delivered = true
}

const JOB_ID = /^agent_(.+)_[0-9a-f]{8}$/
const SUBAGENT_START = ['subagent_call', 'subagent_start']
const SUBAGENT_END = ['subagent_result', 'subagent_done', 'subagent_error']
const SUBAGENT_TOKENS = ['subagent_token_usage', 'subagent_token_update']

function usageOf(frame) {
  const usage = { prompt: frame.prompt_tokens, completion: frame.completion_tokens, cached: frame.cached_tokens, total: frame.total_tokens }
  return Object.values(usage).some(Number.isFinite) ? usage : null
}

// A run's footer shows its cache hit from the tokens its parent recorded; its context usage is not recorded.
const cacheHit = usage => (usage && usage.cached > 0 && usage.cached <= usage.prompt ? boundedRatio(usage.cached, usage.prompt) : null)

// The state names the runtime uses for a run.
function runState(frame, type) {
  if (frame.interrupted || frame.final_state === 'interrupted') return 'interrupted'
  if (frame.cancelled || frame.final_state === 'cancelled') return 'cancelled'
  if (type === 'subagent_error' || frame.success === false || frame.final_state === 'error' || frame.error) return 'error'
  return 'done'
}

// Sub-agent runs are aggregated from the parent's stream; only runs with a job id are listed.
function noteSubagent(chat, frame) {
  const type = kindOf(frame)
  const jobId = frame.job_id
  const activity = typeof type === 'string' && type.startsWith('subagent_tool')
  if (!jobId || !JOB_ID.test(jobId)) return false
  if (!SUBAGENT_START.includes(type) && !SUBAGENT_END.includes(type) && !SUBAGENT_TOKENS.includes(type) && !activity) return false
  const at = time(frame.ts || frame.timestamp)
  let run = chat.subagentRuns.get(jobId)
  if (!run) {
    run = { jobId, name: JOB_ID.exec(jobId)[1], state: 'running', task: '', background: false, at, usage: null, tools: [] }
    chat.subagentRuns.set(jobId, run)
  }
  if (frame.name || frame.subagent) run.name = frame.name || frame.subagent
  run.at = Math.min(run.at || at, at)
  // Every frame moves the run forward; a view remembers the count it was read at.
  run.rev = (run.rev || 0) + 1
  if (SUBAGENT_START.includes(type)) {
    run.task = clip(frame.task, 160)
    run.background = Boolean(frame.background)
  } else if (SUBAGENT_END.includes(type)) {
    run.state = runState(frame, type)
    run.usage = usageOf(frame) || run.usage
  } else if (SUBAGENT_TOKENS.includes(type)) {
    run.usage = usageOf(frame) || run.usage
  } else {
    run.tools.push({ tool: frame.tool_name || frame.tool || 'Tool', activity: frame.activity || type.replace('subagent_tool_', ''), detail: clip(frame.detail, 160), at })
  }
  const view = chat.subagentViews.get(jobId)
  if (view) view.stats.cacheHit = cacheHit(run.usage)
  return true
}

// A run's conversation is a message list; the messages inherited from the parent are followed by a divider.
function applyConversation(view, result) {
  const messages = snapshotMessages((result.messages || []).map(untagToolResult))
  const inherited = Number(result.meta?.inherited_message_count) || 0
  if (inherited > 0 && inherited < messages.length) {
    messages.splice(inherited, 0, {
      id: `inherited:${view.jobId}`, role: 'context', kind: 'inherited', by: 'Inherited from the parent Creature',
      content: '', at: messages[inherited].at || messages[inherited - 1].at || 0,
    })
  }
  view.raw = result.messages || []
  view.messages = messages
  view.name = result.name || view.name
  view.canReceive = Boolean(result.can_receive)
  view.live = Boolean(result.live)
  view.interactive = Boolean(result.interactive)
  view.inherited = inherited
  view.loaded = true
}

// KT 2.2.5 can carry the previous user turn through an automatic trigger.
// Only trust an address that advances beyond the trigger's own turn. Treat
// reuse like an unnumbered reply for the transcript and inline state, while
// retaining the original events for Trajectory and the session log.
function chatFrame(run, frame) {
  const type = kindOf(frame)
  const turn = turnKey(frame)
  if (type === 'trigger_fired' || type === 'wire_inbound' || type === 'background_result') {
    run.trigger = turn
  } else if (type === 'user_input' || type === 'user_message') {
    run.trigger = null
  } else if (type === 'processing_start') {
    run.reused = turn && turn === run.trigger ? turn : null
    run.trigger = null
  }
  const reused = turn && turn === run.reused
  if (type === 'processing_end' || type === 'idle' || isProcessingError(frame)) run.reused = null
  return reused ? { ...frame, turn_index: null, branch_id: null } : frame
}

function transcriptBoundary(frame) {
  const type = frame.type === 'activity' ? frame.activity_type : frame.type
  return toolMessage(frame) || (['wire_inbound', 'activity:wire_inbound'].includes(type) ? inbound(frame) : null)
}

function latestBoundary(messages, turn, at, includeTies = true) {
  let previous = null
  for (const row of messages) {
    const boundary = row.role === 'tool' || row.role === 'inbound' || row.kind === 'assistant-image'
    const matches = row.turn === turn || (row.role === 'inbound' && !row.turn)
    if (boundary && matches && (row.at < at || (includeTies && row.at === at)) && (!previous || row.at >= previous.at)) {
      previous = row
    }
  }
  return previous
}

function assistantSegment(turn, boundary) {
  return boundary ? `assistant:${turn}:after:${boundary.id}` : `assistant:${turn}`
}

function reconcileAssistantIds(messages) {
  for (const row of messages) {
    if (row.role !== 'assistant' || row.kind === 'assistant-image') continue
    // Text streamed without a turn number is keyed by the turn it was streamed in.
    const key = row.turn || row.streamKey
    if (!key) continue
    const boundary = latestBoundary(messages, row.turn, row.at, false)
    const anchored = row.boundary && messages.find(entry => entry.id === row.boundary)
    if (boundary && (!anchored || boundary.at > anchored.at)) {
      row.id = assistantSegment(key, boundary)
      row.boundary = boundary.id
    }
  }
}

// A Creature whose frames carry no turn number still needs one key for the text of the turn it is
// streaming, so each of those turns gets a key of its own.
const liveKey = chat => `live:${++chat.liveTurns}`

// A reply streamed by a Creature with no turn number cannot be found again by id when its stored
// copy arrives, so the stored copy takes the live row over through what both sides share: the
// boundary the text follows and the text itself.
function streamedRow(messages, message) {
  if (message.turn != null || !message.content) return null
  if (message.role === 'error') {
    // A failure reaches the store and the socket in the same moment, in either order.
    return messages.find(row => row.role === 'error' && row.streamed && row.content === message.content
      && Math.abs(row.at - message.at) < 1000) || null
  }
  if (message.role !== 'assistant') return null
  return messages.find(row => row.role === 'assistant' && row.streamed && row.at <= message.at
    && latestBoundary(messages, row.turn, row.at)?.id === message.boundary
    && (row.content.includes(message.content) || message.content.includes(row.content))) || null
}

// The stored copy names the row from here on, so later pages find it by id; text the store has
// not caught up with is kept.
function adoptStreamed(row, message) {
  Object.assign(row, {
    id: message.id, streamed: false, streamKey: undefined,
    content: row.content.length >= message.content.length ? row.content : message.content,
  })
  if (message.role === 'assistant') row.boundary = message.boundary
  return row
}

function updateModelStatus(chat, frame) {
  const type = frame.type === 'activity' ? frame.activity_type : frame.type
  const at = time(frame.ts || frame.timestamp)
  recordChatStats(chat.stats, frame, type, at)
  if (!['session_info', 'model_switched', 'token_usage', 'context_cleared', 'compact_complete'].includes(type)) return

  // Model updates can carry a new window size without measuring the prompt.
  const { context_tokens: reported, ...metadata } = frame
  const used = type === 'context_cleared' ? 0
    : reported ?? (type === 'token_usage' ? frame.prompt_tokens : type === 'compact_complete' ? 0 : undefined)
  if (Number.isFinite(used) && used >= 0 && at >= chat.contextStatusAt) {
    chat.model.context_tokens = used
    chat.contextStatusAt = at
  }
  if (at < chat.modelStatusAt) return
  if (frame.llm_name && chat.settings?.effective_model !== frame.llm_name) chat.settings = null
  chat.modelStatusAt = at
  chat.model = { ...chat.model, ...metadata }
}

export function channelMessage(frame) {
  return {
    id: `channel:${frame.message_id || frame._history_key || `${frame.sender}:${frame.timestamp}`}`,
    role: 'channel', by: frame.sender || 'Channel', content: text(frame.content), at: time(frame.timestamp),
    own: frame.sender === channelUser,
    detail: frame._history_detail,
  }
}

function inbound(frame) {
  const at = time(frame.ts || frame.timestamp)
  return {
    id: `inbound:${frame.delivery_id || `${frame.from}:${frame.to}:${frame.source_turn_index}:${at}:${frame.content || frame.content_preview}`}`,
    role: 'inbound', by: `${frame.from || 'Creature'} → ${frame.to || frame.source || 'this Creature'}`,
    content: frame.content || frame.content_preview || '', at, turn: turnKey(frame),
    kind: frame.source_event_type === 'group_send' ? 'Direct message' : 'Output handoff',
    detail: frame._history_detail,
  }
}

const isProcessingError = frame => frame.type === 'processing_error'
  || (frame.type === 'activity' && frame.activity_type === 'processing_error')
// The frames that decide what a snapshot of the backend would also report.
const TURN_FRAMES = new Set(['processing_start', 'processing_end', 'idle'])

function processingErrorMessage(frame) {
  const detail = text(frame.error || frame.detail || frame.content)
  const turn = turnKey(frame)
  return {
    id: `error:${turn || frame._history_key || frame.event_id || `${frame.ts}:${detail}`}`,
    role: 'error', by: frame.error_type || 'Turn failed',
    content: detail || 'The model request failed.',
    at: time(frame.ts || frame.timestamp),
  }
}

function updateFailureStatus(chat, frame) {
  const failed = isProcessingError(frame)
  if (!failed && frame.type !== 'processing_start') return
  const at = time(frame.ts || frame.timestamp)
  if (at < chat.failureStatusAt) return
  chat.failureStatusAt = at
  chat.failed = failed
}

function userMessage(frame, live = false) {
  const parts = frame.content ?? frame.message?.content
  const content = text(parts)
  const images = messageImages(parts)
  const input = frame.pending_id || frame.input_event_id || frame.metadata?.pending_id || (live ? frame.event_id : null)
  const turn = turnKey(frame)
  const at = time(frame.ts || frame.timestamp)
  const detail = frame._history_detail
  if (!content && !images.length && !detail) return null
  return {
    id: input ? `user:${input}` : turn && !images.length && content ? `user:${turn}:${content}` : `history:${frame._history_key || frame.event_id || at}`,
    role: 'user', by: 'You', content, images, detail, at, turn,
  }
}

function assistantImageMessage(frame, known, rows, history = false) {
  const turn = turnKey(frame)
  const at = time(frame.ts || frame.timestamp)
  const images = messageImages([{ type: 'image', url: frame.url, meta: frame.meta ?? { source_name: frame.source_name } }])
  const detail = frame._history_detail
  if (!images.length && !detail) return null
  const reference = frame._history_key ?? frame.event_id ?? frame.id
  const imageHistoryKey = history ? String(reference ?? `${turn}:${at}`) : null
  const baseId = `assistant-image:${history ? imageHistoryKey : `${turn}:${reference ?? at}`}`
  let match
  let id = baseId
  if (history) {
    match = known.find(row => row.imageHistoryKey === imageHistoryKey)
    if (!match) {
      const candidates = known.filter(row => row.kind === 'assistant-image' && !row.imageHistoryKey && row.turn === turn
        && (turn || Math.abs(row.at - at) < 250) && !rows.some(entry => entry.id === row.id))
      const matching = images.length ? candidates.filter(row => row.images[0]?.url === images[0].url)
        : candidates.filter(row => Math.abs(row.at - at) < 100)
      match = matching.sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0]
    }
  } else {
    const matching = known.filter(row => row.imageLiveKey === baseId)
    match = matching.find(row => row.images[0]?.url === images[0]?.url)
    if (matching.length) id = `${baseId}:${matching.length}`
  }
  return {
    id: match?.id || id, role: 'assistant', kind: 'assistant-image', content: '', images, turn, at, detail,
    imageHistoryKey, imageLiveKey: history ? match?.imageLiveKey : baseId,
    historyId: frame._history_id, stream: frame._history_stream,
  }
}

export function historyMessages(items, known = []) {
  const rows = []
  const run = {}
  // Text of a Creature whose events carry no turn number is read the way the live stream writes
  // it: one row per stretch of text that follows the same boundary, broken where a turn ends.
  let segment = null
  for (const event of items) {
    const frame = chatFrame(run, event)
    const key = frame._history_key || frame.event_id
    const at = time(frame.ts || frame.timestamp)
    const turn = turnKey(frame)
    const boundary = transcriptBoundary(frame)
    if (TURN_FRAMES.has(frame.type) || isProcessingError(frame)) segment = null
    if (boundary) {
      mergeMessage(rows, boundary)
    } else if (frame.type === 'context_cleared' || frame.activity_type === 'context_cleared') {
      mergeMessage(rows, contextMessage(frame))
    } else if (kindOf(frame) === 'compact_complete') {
      mergeMessage(rows, compactMessage(frame))
    } else if (['user_input', 'user_message', 'user_input_injected'].includes(frame.type)) {
      const user = userMessage(frame)
      if (user) mergeMessage(rows, user)
    } else if (subagentMessage(frame)) {
      mergeMessage(rows, subagentMessage(frame))
    } else if (['assistant_image', 'image'].includes(frame.type)) {
      const image = assistantImageMessage(frame, known, rows, true)
      if (image) mergeMessage(rows, image)
    } else if (['text', 'text_chunk', 'assistant_text'].includes(frame.type)) {
      const earlier = latestBoundary(known, turn, at, false)
      const local = latestBoundary(rows, turn, at)
      const previous = local && (!earlier || local.at >= earlier.at) ? local : earlier
      if (!turn && (!segment || segment.boundary !== previous?.id)) segment = { id: `segment:${key || at}`, boundary: previous?.id }
      const id = turn ? assistantSegment(turn, previous) : segment.id
      const existing = rows.find(row => row.id === id)
      if (existing) existing.content += text(frame.content)
      else rows.push({ id, role: 'assistant', content: text(frame.content), at, turn, boundary: previous?.id })
    } else if (isProcessingError(frame)) {
      mergeMessage(rows, processingErrorMessage(frame))
    } else if (isWidgetFrame(frame)) {
      applyWidgetFrame(rows, frame, at, { history: true })
    }
  }
  return rows
}

export function snapshotMessages(items, known = []) {
  const rows = []
  for (const item of items) {
    if (item.role === 'user') {
      const user = userMessage(item)
      if (user) rows.push(user)
    }
    const content = text(item.content)
    if (item.role === 'assistant' && (content || Array.isArray(item.content) || item._history_detail)) {
      if (item.metadata?.compact_summary) {
        rows.push({ id: item._history_key, role: 'context', kind: 'compacted', by: 'Context compacted', content: '', round: null, at: time(item.timestamp) })
      } else if (!item._history_detail && Array.isArray(item.content) && messageImages(item.content).length) {
        let paragraph = []
        let start = 0
        const appendText = () => {
          const plain = text(paragraph)
          if (plain) rows.push({ id: `${item._history_key}:text:${start}`, role: 'assistant', content: plain, at: time(item.timestamp) })
          paragraph = []
        }
        item.content.forEach((part, index) => {
          const [image] = messageImages([part])
          if (!image) {
            if (!paragraph.length) start = index
            paragraph.push(part)
            return
          }
          appendText()
          const frame = { ...item, _history_key: `${item._history_key}:image:${index}`, url: image.url, source_name: image.name }
          mergeMessage(rows, assistantImageMessage(frame, known, rows, true))
        })
        appendText()
      } else if (content || item._history_detail) {
        rows.push({
          id: item._history_key, role: 'assistant', content, images: messageImages(item.content), at: time(item.timestamp),
          detail: item._history_detail, historyId: item._history_id, stream: item._history_stream,
        })
      }
    }
    for (const call of item.tool_calls || []) {
      mergeMessage(rows, toolMessage({
        ...item, type: 'tool_call', call_id: call.id, name: call.function?.name || call.name,
        args: call.function?.arguments ?? call.arguments,
      }))
    }
    if (item.role === 'tool') mergeMessage(rows, toolMessage(snapshotToolResult(item)))
  }
  return rows
}

export function createChat(graph, onChannelActivity, onCreatureFrame = () => {}) {
  const states = reactive(new Map())
  const connection = reactive({ chat: false })
  const toasts = reactive([])
  const toastTimers = new Map()
  const subagentTimers = new Map()
  let queueRequest = 0
  let chatSocket = null
  let socketGeneration = 0
  let jobsTimer = null
  let stopSockets = () => {}

  function dismissToast(id) {
    clearTimeout(toastTimers.get(id))
    toastTimers.delete(id)
    const index = toasts.findIndex(toast => toast.id === id)
    if (index >= 0) toasts.splice(index, 1)
  }

  function showToast(chat, creature, row) {
    const id = JSON.stringify([chat.graphId, chat.key, row.eventId])
    const requested = Number(row.spec.duration_ms)
    const duration = requested > 0 ? Math.min(requested, 15000) : 4000
    if (toasts.length >= 4) dismissToast(toasts[0].id)
    toasts.push({ id, graphId: chat.graphId, name: creature.name, row })
    toastTimers.set(id, setTimeout(() => dismissToast(id), duration))
  }

  // A sub-agent's text is not streamed, so its conversation is fetched again when its run reports activity.
  function reloadSubagent(chat, current) {
    clearTimeout(subagentTimers.get(chat.key))
    subagentTimers.set(chat.key, setTimeout(() => {
      subagentTimers.delete(chat.key)
      if (chat.selectedSubagent) void loadSubagent(chat.key, chat.selectedSubagent, graph.value || current)
    }, 300))
  }

  function nodeId(key, graphId) {
    return key.startsWith('creature:') ? key : `${graphId}:${key}`
  }

  function forgetNode(key, graphId) {
    clearTimeout(subagentTimers.get(key))
    subagentTimers.delete(key)
    states.get(nodeId(key, graphId))?.ui?.dispose()
    states.delete(nodeId(key, graphId))
  }

  function transmit(key, frame) {
    const creature = graph.value?.creatures.find(item => creatureKey(item.creature_id) === key)
    if (!creature || chatSocket?.readyState !== 1) return false
    // KT validates an inline block against the stored assistant message.
    if (frame.type === 'inline_ui_state' && forNode(key).streamingId === `${frame.ui_turn}:${frame.ui_branch}`) return false
    chatSocket.send(JSON.stringify({ ...frame, target: creature.name }))
    return true
  }

  function forNode(key, graphId = graph.value?.graph_id) {
    const id = nodeId(key, graphId)
    if (!states.has(id)) {
      states.set(id, {
        key, graphId,
        ui: key.startsWith('creature:') ? createChatUi(frame => transmit(key, frame), text => send(key, text)) : null,
        messages: [], draft: '', scroll: null, mode: 'chat', processing: false, failed: false, failureStatusAt: 0, error: '', notice: '', unread: 0,
        history: null, lastInput: '', model: {}, modelStatusAt: 0, contextStatusAt: 0, streamingId: null, liveTurns: 0, inventory: null,
        stats: { turns: null, cacheHit: null, cacheAt: 0 },
        attachments: [], addingImages: false, submitting: false, rejectedImage: null,
        messageQueue: { instance: null, revision: -1, applied: 0, messages: [], busy: new Set(), editing: null, retry: null },
        promoted: new Set(), jobs: [], jobsError: '', jobsRequest: 0, reveal: null,
        subagentRuns: new Map(), subagentViews: new Map(), selectedSubagent: null,
        turnFrames: 0, streamConnection: null, liveCompletion: null, lastCompletion: null, chatRun: {},
        promptFrames: 0, promptSeen: new Map(), turnStateRequest: 0,
        widgetHistory: createWidgetHistory(), waitingWidgets: new Map(),
      })
    }
    return states.get(id)
  }

  // The view of one sub-agent run: its own messages and composer state, with the parent's jobs still in the footer.
  function subagentView(key, jobId) {
    const chat = forNode(key)
    if (!chat.subagentViews.has(jobId)) {
      chat.subagentViews.set(jobId, {
        key, graphId: chat.graphId, jobId, name: JOB_ID.exec(jobId)?.[1] || 'Sub-agent',
        messages: [], raw: [], draft: '', scroll: null, processing: false, failed: false, error: '', notice: '', unread: 0,
        history: null, lastInput: '', model: {}, streamingId: null, inventory: null,
        stats: { turns: null, cacheHit: null, cacheAt: 0 },
        attachments: [], addingImages: false, submitting: false, rejectedImage: null,
        promoted: new Set(), jobs: [], jobsError: '', reveal: null,
        loading: false, loaded: false, stale: false, rev: 0, canReceive: false, live: false, interactive: false, inherited: 0,
      })
      chat.subagentViews.get(jobId).stats.cacheHit = cacheHit(chat.subagentRuns.get(jobId)?.usage)
    }
    return chat.subagentViews.get(jobId)
  }

  function subagentRuns(key) {
    return [...forNode(key).subagentRuns.values()].sort((left, right) => left.at - right.at)
  }

  async function loadSubagent(key, jobId, current = graph.value) {
    const view = subagentView(key, jobId)
    if (!current) return false
    // A refresh that arrives mid-read is not dropped: it runs again once the read lands.
    if (view.loading) {
      view.stale = true
      return false
    }
    view.loading = true
    const rev = forNode(key).subagentRuns.get(jobId)?.rev ?? 0
    if (!view.loaded) view.notice = 'Loading the sub-agent conversation…'
    try {
      applyConversation(view, await request(`${creatureUrl(current, key)}/subagents/conversation?job_id=${encode(jobId)}`))
      view.rev = rev
      view.error = ''
      view.notice = ''
      return true
    } catch (error) {
      view.error = error.message
      view.notice = ''
      return false
    } finally {
      view.loading = false
      if (view.stale) {
        view.stale = false
        void loadSubagent(key, jobId, current)
      }
    }
  }

  function selectSubagent(key, jobId) {
    const chat = forNode(key)
    chat.selectedSubagent = jobId || null
    if (!jobId) return
    // A run keeps working while another tab is open, so a view that fell behind is read again.
    const view = subagentView(key, jobId)
    if (!view.loaded || view.rev !== (chat.subagentRuns.get(jobId)?.rev ?? 0)) void loadSubagent(key, jobId)
  }

  async function sendToSubagent(key, jobId, message) {
    const current = graph.value
    const view = subagentView(key, jobId)
    const content = message.trim()
    // The sending state belongs to the run, so another view of it cannot send the same draft again.
    if (!current || !content || view.submitting) return false
    view.submitting = true
    view.error = ''
    try {
      const result = await request(`${creatureUrl(current, key)}/subagents/${encode(view.name)}/send`, {
        method: 'POST', body: { content, job_id: jobId },
      })
      // A continued side thread answers under a new job id, and only a reader still on the old thread follows it.
      const chat = forNode(key)
      if (result.job_id && result.job_id !== jobId && chat.selectedSubagent === jobId) chat.selectedSubagent = result.job_id
      await loadSubagent(key, result.job_id || jobId, current)
      return true
    } catch (error) {
      view.error = error.message
      return false
    } finally {
      view.submitting = false
    }
  }

  const creatureUrl = (current, key) => `/api/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}`
  // Background jobs are the promoted tool jobs the runtime still reports as running.
  const backgroundJobs = chat => chat.jobs.filter(job => job.job_type === 'tool' && chat.promoted.has(job.job_id))

  // Job state is not pushed, so the list is polled for as long as a background job is running.
  function syncJobsTimer() {
    const active = [...states.values()].some(chat => backgroundJobs(chat).length)
    if (active && !jobsTimer) {
      jobsTimer = setInterval(() => {
        for (const chat of [...states.values()]) if (chat.promoted.size) void refreshJobs(chat.key, graph.value)
      }, JOBS_INTERVAL)
    } else if (!active && jobsTimer) {
      clearInterval(jobsTimer)
      jobsTimer = null
    }
  }

  async function refreshJobs(key, current = graph.value) {
    if (!current || !key.startsWith('creature:')) return false
    const chat = forNode(key, current.graph_id)
    const requestId = ++chat.jobsRequest
    try {
      const jobs = await request(`${creatureUrl(current, key)}/jobs`)
      if (!Array.isArray(jobs)) throw new Error('The running jobs could not be read.')
      // An answer a later request has overtaken was read before the jobs it does not list had started.
      if (requestId !== chat.jobsRequest) return false
      chat.jobs = jobs
      chat.jobsError = ''
      return true
    } catch (error) {
      if (requestId === chat.jobsRequest) chat.jobsError = error.message
      return false
    } finally {
      syncJobsTimer()
    }
  }

  // A prompt is broadcast once, when it opens, and a turn's frames stop at the socket. After a
  // reload or a reconnect the backend is asked what is still waiting and what is still running.
  async function syncTurnState(key, current = graph.value) {
    if (!current || !key.startsWith('creature:')) return false
    const chat = forNode(key, current.graph_id)
    const turnMark = chat.turnFrames
    const promptMark = chat.promptFrames
    const requestId = ++chat.turnStateRequest
    let state
    try {
      state = await request(`/api/workbench/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/turn-state`)
    } catch {
      // A backend without this route leaves the socket frames as the only source.
      return false
    }
    if (requestId !== chat.turnStateRequest || current.graph_id !== graph.value?.graph_id) return false
    // A frame that arrived while the request was in flight is the newer word for its prompt.
    const settled = eventId => (chat.promptSeen.get(eventId) || 0) > promptMark
    reconcileWaits(chat, state?.awaiting_widgets, settled)
    const waiting = new Set()
    for (const prompt of Array.isArray(state?.prompts) ? state.prompts : []) {
      if (settled(prompt.event_id)) continue
      const existing = chat.messages.find(row => row.id === `prompt:${prompt.event_id}`)
      const recover = existing?.submission?.generation !== socketGeneration
      const row = applyWidgetFrame(chat.messages, {
        type: 'widget', event_id: prompt.event_id, interactive: true, surface: prompt.surface,
        payload: { renderer: prompt.renderer, spec: prompt.spec },
      }, Date.now(), { snapshot: true, recover })
      if (row) waiting.add(row.eventId)
    }
    for (const row of chat.messages) {
      if (isWaitingPrompt(row) && !waiting.has(row.eventId) && !settled(row.eventId)) row.state = 'closed'
    }
    if (chat.turnFrames === turnMark) {
      chat.processing = Boolean(state?.processing)
      // A disconnect can hide processing_end while an inline edit is waiting
      // for its assistant message to reach KT's event log.
      if (state?.processing === false && chat.streamingId != null && chat.streamConnection !== socketGeneration) {
        chat.streamingId = null
        chat.ui.flushPending()
      }
    }
    // Only the event log names tool calls by their job id.
    if (chat.history?.stream === 'events') {
      // A job that started while the list was being read may not be in it yet, so only what was already running is settled.
      const live = new Set()
      for (const row of chat.messages) if (row.state === 'running' && row.jobId) live.add(row.jobId)
      for (const run of chat.subagentRuns.values()) if (run.state === 'running') live.add(run.jobId)
      if (await refreshJobs(key, current)) settleOrphans(chat, chat.jobs, live)
    }
    return true
  }

  async function promote(key, jobId) {
    const current = graph.value
    const chat = forNode(key)
    if (!current || !jobId) return false
    try {
      const result = await request(`${creatureUrl(current, key)}/promote/${encode(jobId)}`, { method: 'POST' })
      if (result.status !== 'promoted') {
        chat.error = 'That job can no longer be moved to background.'
        return false
      }
      chat.promoted.add(jobId)
      void refreshJobs(key, current)
      return true
    } catch (error) {
      chat.error = error.message
      return false
    }
  }

  async function stopJob(key, jobId) {
    const current = graph.value
    const chat = forNode(key)
    if (!current || !jobId) return false
    try {
      await request(`${creatureUrl(current, key)}/tasks/${encode(jobId)}/stop`, { method: 'POST' })
      await refreshJobs(key, current)
      return true
    } catch (error) {
      chat.error = error.message
      return false
    }
  }

  // Chat and trajectory locate each other through one request the other view picks up.
  let reveals = 0
  function reveal(key, target, mode) {
    const chat = forNode(key)
    chat.mode = mode
    chat.reveal = { ...target, mode, nonce: ++reveals }
  }
  const revealRecord = (key, recordId) => { if (recordId) reveal(key, { record: recordId }, 'trajectory') }
  const revealMessage = (key, target) => { if (target) reveal(key, target, 'chat') }

  function setMode(key, mode) {
    const chat = forNode(key)
    chat.reveal = null
    chat.mode = mode
  }

  function takeReveal(key, mode, nonce) {
    const chat = forNode(key)
    const target = chat.reveal
    if (!target || target.mode !== mode || target.nonce !== nonce || chat.mode !== mode) return null
    chat.reveal = null
    return target
  }

  async function updateMessageQueue(key, current, options) {
    const sequence = ++queueRequest
    const chat = forNode(key, current.graph_id)
    const snapshot = await requestMessageQueue(current.graph_id, key.slice(9), options)
    if (typeof snapshot?.instance !== 'string' || !Number.isInteger(snapshot.revision) || !Array.isArray(snapshot.messages)) {
      throw new Error('The Creature message queue is unavailable.')
    }
    if (current.graph_id !== graph.value?.graph_id) return
    const queue = chat.messageQueue
    if (snapshot.instance === queue.instance ? snapshot.revision < queue.revision : sequence < queue.applied) return
    queue.instance = snapshot.instance
    queue.revision = snapshot.revision
    queue.applied = Math.max(queue.applied, sequence)
    const delivered = new Set(chat.messages.filter(row => row.role === 'user').map(row => row.id))
    queue.messages = snapshot.messages.filter(message => !delivered.has(`user:${message.id}`))
    if (queue.editing && !queue.messages.some(message => message.id === queue.editing.id)) queue.editing = null
  }

  async function refreshMessageQueue(key, current) {
    try { await updateMessageQueue(key, current) } catch { /* The next refresh can recover. */ }
  }

  async function changeMessageQueue(key, id, action, text) {
    const current = graph.value
    if (!current?.creatures.some(item => creatureKey(item.creature_id) === key)) return false
    const chat = forNode(key, current.graph_id)
    const queue = chat.messageQueue
    if (queue.busy.has(id)) return false
    queue.busy.add(id)
    chat.error = ''
    const options = action === 'edit' ? { method: 'PATCH', body: { text } }
      : action === 'withdraw' ? { method: 'DELETE' } : { method: 'POST', steer: true }
    try {
      await updateMessageQueue(key, current, { ...options, id })
      return true
    } catch (error) {
      chat.error = error.message
      if (error.status === 409) await refreshMessageQueue(key, current)
      return false
    } finally {
      queue.busy.delete(id)
    }
  }

  function route(frame, current) {
    if (frame.type === 'channel_message') {
      const chat = forNode(channelKey(frame.channel), current.graph_id)
      const message = channelMessage(frame)
      const exists = chat.messages.some(row => row.id === message.id)
      mergeMessage(chat.messages, message)
      if (!exists) {
        chat.unread += 1
        onChannelActivity?.(frame.channel)
      }
      return
    }
    const creature = current.creatures.find(item => item.name === frame.source)
    if (!creature) return
    const chat = forNode(creatureKey(creature.creature_id), current.graph_id)
    // Frame ids are numbered per connection, so the trajectory is told which connection this frame came from.
    onCreatureFrame(creatureKey(creature.creature_id), frame, socketGeneration)
    frame = chatFrame(chat.chatRun, frame)
    const at = time(frame.ts || frame.timestamp)
    const turn = turnKey(frame)
    const kind = kindOf(frame)
    if (frame.type === 'inline_ui_state') return chat.ui.restore(frame, at || Date.now())
    if (frame.type === 'widget_ack') return chat.ui.acknowledge(frame)
    // These frames decide the turn and prompt state that a snapshot of the backend also reports.
    if (TURN_FRAMES.has(frame.type) || isProcessingError(frame)) chat.turnFrames += 1
    if (isWidgetFrame(frame) && frame.type !== 'widget_state') {
      chat.promptFrames += 1
      chat.promptSeen.set(widgetEventId(frame), chat.promptFrames)
    }
    updateFailureStatus(chat, frame)
    updateModelStatus(chat, frame)
    if (noteSubagent(chat, frame) && chat.selectedSubagent === frame.job_id) reloadSubagent(chat, current)
    if (kind === 'task_promoted' && frame.job_id) {
      chat.promoted.add(frame.job_id)
      markBackground(chat.messages, frame)
      void refreshJobs(chat.key, current)
    } else if (kind === 'background_result') {
      markBackground(chat.messages, frame)
      void refreshJobs(chat.key, current)
    }
    const boundary = transcriptBoundary(frame)
    const subagent = subagentMessage(frame)
    if (boundary) {
      const isNew = !chat.messages.some(row => row.id === boundary.id)
      mergeMessage(chat.messages, boundary)
      if (isNew && boundary.role === 'inbound') chat.unread += 1
    } else if (frame.type === 'context_cleared' || frame.activity_type === 'context_cleared') {
      mergeMessage(chat.messages, contextMessage(frame))
    } else if (kind === 'compact_complete') {
      mergeMessage(chat.messages, compactMessage(frame))
    } else if (subagent) {
      mergeMessage(chat.messages, subagent)
    } else if (isProcessingError(frame)) {
      mergeMessage(chat.messages, { ...processingErrorMessage(frame), streamed: !turn })
      const input = turn && chat.messages.findLast(row => row.role === 'user' && row.turn === turn && row.images?.length)
      if (input) chat.rejectedImage = imageDraftFromMessage(input)
      chat.processing = false
      chat.streamingId = null
      chat.liveCompletion = null
    } else if (isWidgetFrame(frame)) {
      const id = widgetEventId(frame)
      const known = chat.messages.some(row => row.eventId === id)
      const row = applyWidgetFrame(chat.messages, frame, at || Date.now())
      if (!row && (frame.update_target || ['widget_state', 'widget_update', 'widget_close'].includes(frame.type))) {
        chat.widgetHistory.remember(frame, at || Date.now())
      }
      if (!known && row?.role === 'widget') chat.widgetHistory.replay(chat.messages, id)
      if (id && row?.role !== 'prompt') updateWait(chat, row, frame)
      if (!known && !frame.replay && !frame.history && row?.kind === 'notification' && row.surface === 'toast') {
        showToast(chat, creature, row)
      }
      if (!known && !frame.replay && !frame.history && preferences.notifyInput && row?.interactive && isWaitingPrompt(row)) {
        showToast(chat, creature, { eventId: `needs-input:${row.eventId}`, spec: { level: 'info', text: 'Waiting for your input.' } })
      }
      if (frame.type === 'ui_reply_ack' && frame.status === 'unknown' && row && !row.resolved) {
        void syncTurnState(chat.key, current)
      }
    } else if (kind === 'user_input_injected' || frame.type === 'user_input') {
      const user = userMessage(frame, true)
      if (user) {
        chat.lastInput = user.content
        mergeMessage(chat.messages, user)
        const queue = chat.messageQueue
        queue.messages = queue.messages.filter(message => `user:${message.id}` !== user.id)
        if (queue.editing && `user:${queue.editing.id}` === user.id) queue.editing = null
      }
    } else if (frame.type === 'processing_start') {
      chat.processing = true
      chat.streamConnection = socketGeneration
      chat.streamingId = turn || liveKey(chat)
      if (!frame.replay && !frame.history) chat.liveCompletion = { connection: socketGeneration, id: chat.streamingId }
    } else if (frame.type === 'image') {
      const image = assistantImageMessage(frame, chat.messages, [])
      if (image) {
        if (!chat.messages.some(row => row.id === image.id)) chat.unread += 1
        mergeMessage(chat.messages, { ...image, by: creature.name })
      }
    } else if (frame.type === 'text') {
      const previous = latestBoundary(chat.messages, turn, at)
      chat.streamConnection = socketGeneration
      // A turn the socket joined halfway has no key yet; its first chunk opens one for all its text.
      chat.streamingId ||= turn || liveKey(chat)
      const id = assistantSegment(turn || chat.streamingId, previous)
      const row = chat.messages.find(message => message.id === id)
      if (row) row.content += text(frame.content)
      else {
        mergeMessage(chat.messages, {
          id, role: 'assistant', by: creature.name, content: text(frame.content), at, turn, boundary: previous?.id,
          streamed: !turn, streamKey: chat.streamingId,
        })
        chat.unread += 1
      }
    } else if (['processing_end', 'idle'].includes(frame.type)) {
      const live = chat.liveCompletion
      const completed = turn || live?.id
      if (frame.type === 'processing_end' && !frame.replay && !frame.history && live?.connection === socketGeneration
        && (!turn || turn === live.id) && completed !== chat.lastCompletion) {
        chat.lastCompletion = completed
        if (preferences.notifyComplete) {
          showToast(chat, creature, { eventId: `completed:${completed}`, spec: { level: 'info', text: 'Turn finished.' } })
        }
      }
      chat.liveCompletion = null
      chat.processing = false
      chat.streamingId = null
      chat.ui.flushPending()
      if (frame.type === 'processing_end') void loadHistory(creatureKey(creature.creature_id), current)
    } else if (frame.type === 'error') {
      chat.error = text(frame.content)
    }
  }

  // The live registry identifies outstanding waits but has no application
  // document. Look up just those widgets without moving the reader's cursor.
  async function recoverWaitingWidgets(chat, current, target, cursor) {
    const missing = new Set(chat.waitingWidgets.keys())
    if (!missing.size || cursor.stream !== 'events') return
    for (const row of chat.messages) if (row.role === 'widget') missing.delete(row.eventId)
    const requestId = chat.turnStateRequest
    for (let page = 0; missing.size && cursor.has_older && cursor.before && page < INITIAL_PAGES; page++) {
      const result = await requestChatHistory(current.graph_id, target, cursor)
      const next = result.history_page
      if (requestId !== chat.turnStateRequest || current.graph_id !== graph.value?.graph_id
        || next.reset_required || next.history_id !== cursor.history_id || next.stream !== 'events') return
      const events = (result.events || []).filter(event => missing.has(widgetEventId(event)))
      chat.widgetHistory.restore(chat, events, time)
      for (const event of events) if (event.type === 'widget') missing.delete(widgetEventId(event))
      for (const id of missing) if (!chat.waitingWidgets.has(id)) missing.delete(id)
      if (events.length) chat.messages.sort((a, b) => a.at - b.at)
      if (next.before === cursor.before) break
      cursor = next
    }
  }

  async function loadHistory(key, current = graph.value, older = false) {
    if (!current) return false
    const chat = forNode(key, current.graph_id)
    const initial = !older && !chat.history
    const channel = key.startsWith('channel:')
    const target = channel ? `ch:${key.slice(8)}` : key.slice(9)
    try {
      const page = await requestChatHistory(current.graph_id, target, older ? chat.history : null)
      if (page.history_page.reset_required && older) return loadHistory(key, current)
      const events = (page.events || []).map(event => ({
        ...event, _history_id: page.history_page.history_id, _history_stream: page.history_page.stream,
      }))
      const entries = channel ? page.messages.map(channelMessage)
        : page.history_page.stream === 'snapshot'
          ? snapshotMessages(page.messages.map(item => ({
              ...item, _history_id: page.history_page.history_id, _history_stream: 'snapshot',
            })), chat.messages)
          : historyMessages(events.filter(event => !isWidgetFrame(event)), chat.messages)
      if (!channel && page.history_page.stream !== 'snapshot') {
        // Older pages can reveal a boundary before a reply already on screen.
        reconcileAssistantIds([...chat.messages, ...entries])
      }
      if (!channel) {
        for (const event of events) {
          if (event.type === 'inline_ui_state') chat.ui.restore(event, time(event.ts || event.timestamp))
          updateFailureStatus(chat, event)
          updateModelStatus(chat, event)
        }
      }
      // Only the stored event stream names its text by boundary, which is what a live row without a
      // turn number can be matched against.
      const stored = !channel && page.history_page.stream === 'events'
      for (const entry of entries) {
        const message = {
          ...entry, by: entry.by || current.creatures.find(item => item.creature_id === target)?.name,
          ...(entry.detail ? { historyId: page.history_page.history_id, stream: page.history_page.stream } : {}),
        }
        const streamed = stored ? streamedRow(chat.messages, message) : null
        if (streamed) adoptStreamed(streamed, message)
        else mergeMessage(chat.messages, message)
      }
      // With equal timestamps the tool call precedes its widget.
      if (stored) {
        if (chat.history && chat.history.history_id !== page.history_page.history_id) chat.widgetHistory.clear()
        chat.widgetHistory.restore(chat, events, time)
      }
      chat.messages.sort((left, right) => left.at - right.at)
      if (!channel) {
        const known = chat.promoted.size
        for (const event of page.events || []) {
          noteSubagent(chat, event)
          if (kindOf(event) !== 'task_promoted' && kindOf(event) !== 'background_result') continue
          if (event.job_id && kindOf(event) === 'task_promoted') chat.promoted.add(event.job_id)
          markBackground(chat.messages, event)
        }
        if (chat.promoted.size && (chat.promoted.size > known || !older)) void refreshJobs(key, current)
      }
      if (older || !chat.history || chat.history.history_id !== page.history_page.history_id) {
        chat.history = page.history_page
      }
      if (!channel && !older) await syncTurnState(key, current)
      if (!chat.lastInput) chat.lastInput = [...chat.messages].reverse().find(row => row.role === 'user')?.content || ''
      if (initial) {
        for (let loaded = 1; loaded < INITIAL_PAGES && chat.history.has_older && visibleMessages(chat.messages) < INITIAL_MESSAGES; loaded++) {
          if (!(await loadHistory(key, current, true))) break
        }
      }
      if (!older && !channel && chat.waitingWidgets.size) {
        await recoverWaitingWidgets(chat, current, target, initial ? chat.history : page.history_page)
      }
      return true
    } catch (error) {
      chat.error = error.message
      return false
    }
  }

  async function loadDetail(key, message) {
    const chat = forNode(key)
    const graphId = graph.value?.graph_id
    if (!graphId) return
    const channel = key.startsWith('channel:')
    const target = channel ? `ch:${key.slice(8)}` : key.slice(9)
    try {
      if (message.role === 'tool') {
        for (const [part, detail] of Object.entries(message.details)) {
          const query = new URLSearchParams({ stream: detail.stream, ref: detail.ref, history_id: detail.historyId })
          const { record } = await request(`/api/sessions/${encode(graphId)}/creatures/${encode(target)}/history/detail?${query}`)
          const restored = detail.stream === 'snapshot'
            ? snapshotMessages([record]).find(row => row.id === message.id)
            : toolMessage(record)
          if (!restored) throw new Error('The full tool record is unavailable.')
          if (part === 'args') {
            message.args = restored.args
            message.fullArgs = true
          } else {
            message.content = restored.content
            message.media = mergeToolMedia(message.media, restored.media)
            message.canvasPreview = restored.canvasPreview || message.canvasPreview
            message.fullResult = true
          }
          delete message.details[part]
        }
        return
      }
      if (!message.detail) return
      const query = new URLSearchParams({
        stream: message.stream, ref: message.detail, history_id: message.historyId,
      })
      const { record } = await request(`/api/sessions/${encode(graphId)}/creatures/${encode(target)}/history/detail?${query}`)
      if (message.kind === 'assistant-image') {
        const restored = assistantImageMessage(record, [], [])
        if (!restored?.images.length) throw new Error('This image is unavailable.')
        message.images = restored.images
        message.detail = null
        return
      }
      if (message.role === 'assistant' && message.stream === 'snapshot') {
        const restored = snapshotMessages([{ ...record, _history_key: message.id }])
        if (!restored.length) throw new Error('The full message is unavailable.')
        const index = chat.messages.findIndex(row => row.id === message.id)
        if (index >= 0) chat.messages.splice(index, 1, ...restored)
        return
      }
      const restored = message.role === 'user' ? userMessage(record) : channel ? channelMessage(record) : inbound(record)
      if (!restored) throw new Error('The full message is unavailable.')
      message.content = restored.content
      if (message.role === 'user') {
        message.images = restored.images
        message.fullResult = true
      }
      message.detail = null
    } catch (failure) {
      chat.error = failure.message
    }
  }

  const subscription = () => graph.value && [
    graph.value.graph_id,
    ...graph.value.creatures.map(item => `${item.creature_id}:${item.name}`).sort(),
    ...graph.value.channels.map(item => `#${item.name}`).sort(),
  ].join('|')

  const stopWatch = watch(subscription, () => {
    stopSockets()
    const current = graph.value
    if (!current?.creatures.length) return
    const base = `/ws/sessions/${encode(current.graph_id)}`
    const keys = current.creatures.map(item => creatureKey(item.creature_id))
    const refreshQueues = () => { for (const key of keys) void refreshMessageQueue(key, current) }
    refreshQueues()
    const queueTimer = setInterval(refreshQueues, 1500)
    const closeChat = reconnectSocket(
      `${base}/creatures/${encode(current.creatures[0].creature_id)}/chat`,
      frame => {
        if (frame.type !== 'channel_message') route(frame, current)
      },
      socket => {
        chatSocket = socket
        connection.chat = Boolean(socket)
        if (socket) {
          socketGeneration += 1
          socket.send(JSON.stringify(clientHello))
          for (const key of keys) forNode(key, current.graph_id).ui.flushPending()
          refreshQueues()
          for (const key of keys) void loadHistory(key, current)
        } else {
          for (const key of keys) states.get(nodeId(key, current.graph_id))?.ui.disconnected()
        }
      },
    )
    const closeObserver = reconnectSocket(`${base}/observer`, frame => route(frame, current), socket => {
      if (socket) for (const channel of current.channels) void loadHistory(channelKey(channel.name), current)
    })
    stopSockets = () => { clearInterval(queueTimer); closeChat(); closeObserver() }
  }, { immediate: true })

  function showCommandResult(chat, row, result) {
    if (result.error) throw new Error(result.error)
    const data = result.data
    row.confirmation = data?.type === 'confirm' ? {
      message: data.message, action: data.action, args: data.action_args || '',
    } : null
    row.content = result.output || data?.message || ''
    row.commandState = row.confirmation ? 'pending' : 'done'
    if (data && !['confirm', 'notify', 'text'].includes(data.type)) {
      row.content += '\n' + JSON.stringify(data, null, 2)
    }
    mergeMessage(chat.messages, row)
  }

  async function respondCommand(key, row, confirmed) {
    const chat = forNode(key)
    if (row.commandState !== 'pending') return
    if (!confirmed) {
      row.commandState = 'cancelled'
      row.confirmation = null
      row.content = 'Cancelled.'
      return
    }
    const current = graph.value
    if (!current?.creatures.some(creature => creatureKey(creature.creature_id) === key)) {
      chat.error = 'The Creature is unavailable.'
      return
    }
    row.commandState = 'sending'
    chat.error = ''
    try {
      const { action, args } = row.confirmation
      const result = await request(`/api/workbench/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/command`, {
        method: 'POST', body: { command: action, args },
      })
      showCommandResult(chat, row, result)
    } catch (error) {
      row.commandState = 'pending'
      chat.error = error.message
    }
  }

  async function send(key, message, attachments = []) {
    const current = graph.value
    const chat = forNode(key)
    const plain = message.trim()
    const content = attachments.length ? imageMessageParts(plain, attachments) : plain
    if (!current || !content || chat.submitting) return false
    chat.submitting = true
    chat.error = ''
    chat.notice = ''
    try {
      if (key.startsWith('channel:')) {
        if (attachments.length) throw new Error('Send images to a Creature.')
        const channel = key.slice(8)
        const result = await request(`/api/sessions/topology/${encode(current.graph_id)}/channels/${encode(channel)}/send`, {
          method: 'POST', body: { content, sender: channelUser },
        })
        mergeMessage(chat.messages, channelMessage({
          message_id: result.message_id, sender: channelUser, content, timestamp: Date.now(),
        }))
      } else {
        const creature = current.creatures.find(item => creatureKey(item.creature_id) === key)
        if (!creature) throw new Error('Creature is unavailable')
        if (!attachments.length && plain.startsWith('/')) {
          const [name, ...rest] = content.slice(1).split(/\s+/)
          const inventory = await loadInventory(key)
          const skill = inventory.skills.some(entry => entry.name === name && entry.enabled && !entry.invocation_blocked)
          const command = inventory.commands.some(entry => entry.name === name || entry.aliases?.includes(name))
          if (command || !skill) {
            const route = `/api/workbench/sessions/${encode(current.graph_id)}/creatures/${encode(creature.creature_id)}/command`
            const result = await request(route, { method: 'POST', body: { command: name, args: rest.join(' ') } })
            showCommandResult(chat, {
              id: crypto.randomUUID(), role: 'command', by: `/${name}`,
              at: Date.now(),
            }, result)
            return true
          }
        }
        const queue = chat.messageQueue
        const attachmentIds = attachments.map(item => item.id).join(',')
        const retry = queue.retry
        const id = retry?.text === plain && retry.attachmentIds === attachmentIds ? retry.id : crypto.randomUUID()
        const body = { id, content }
        if (attachments.length && new TextEncoder().encode(JSON.stringify(body)).length > 15 * 1024 * 1024) throw new Error('This message is too large to send.')
        queue.retry = { id, text: plain, attachmentIds }
        await updateMessageQueue(key, current, { method: 'POST', body })
        queue.retry = null
        if (attachments.length) chat.rejectedImage = null
      }
      return true
    } catch (error) {
      chat.error = error.message
      return false
    } finally {
      chat.submitting = false
    }
  }

  async function loadInventory(key) {
    const current = graph.value
    const chat = forNode(key)
    const route = `/api/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/command-inventory`
    const result = await request(route)
    chat.inventory = {
      commands: [...result.commands, { name: 'cd', description: 'Change this Creature’s working directory' }],
      skills: result.skills,
    }
    return chat.inventory
  }

  function replyToPrompt(key, eventId, actionId = '', values = {}) {
    const current = graph.value
    const chat = forNode(key)
    const row = chat.messages.find(message => message.role === 'prompt' && message.eventId === eventId)
    const creature = current?.creatures.find(item => creatureKey(item.creature_id) === key)
    if (!row || row.state !== 'pending' || !creature) return false
    if (!chatSocket || chatSocket.readyState !== 1) {
      chat.error = 'The Creature connection is offline. Try again when it reconnects.'
      return false
    }
    try {
      chatSocket.send(JSON.stringify({
        type: 'ui_reply', target: creature.name, event_id: eventId, action_id: actionId, values, ts: Date.now() / 1000,
      }))
    } catch (error) {
      chat.error = error.message
      return false
    }
    row.state = 'sending'
    row.submission = { actionId, values, generation: socketGeneration }
    chat.promptSeen.set(eventId, ++chat.promptFrames)
    chat.error = ''
    return true
  }

  async function interrupt(key) {
    const current = graph.value
    const chat = forNode(key)
    const turnMark = chat.turnFrames
    try {
      await request(`/api/sessions/${encode(current.graph_id)}/creatures/${encode(key.slice(9))}/interrupt`, { method: 'POST' })
      // A turn that started while the request was in flight was not the one that was stopped.
      if (chat.turnFrames === turnMark) chat.processing = false
    } catch (error) {
      chat.error = error.message
    }
  }

  // An edit immediately followed by a reload should not wait for the debounce.
  function flushUi() {
    for (const chat of states.values()) chat.ui?.flushPending()
  }
  globalThis.window?.addEventListener?.('pagehide', flushUi)

  return {
    forNode, forgetNode, send, changeMessageQueue, respondCommand, replyToPrompt, loadHistory, loadDetail, loadInventory, interrupt, connection, toasts, dismissToast,
    promote, stopJob, refreshJobs, revealRecord, revealMessage, setMode, takeReveal,
    subagentRuns, subagentView, loadSubagent, selectSubagent, sendToSubagent,
    close: () => {
      globalThis.window?.removeEventListener?.('pagehide', flushUi)
      flushUi()
      for (const chat of states.values()) chat.ui?.dispose()
      stopWatch()
      stopSockets()
      clearInterval(jobsTimer)
      jobsTimer = null
      for (const id of toastTimers.keys()) dismissToast(id)
      for (const timer of subagentTimers.values()) clearTimeout(timer)
      subagentTimers.clear()
    },
  }
}

export function reconnectSocket(path, onFrame, onConnection = () => {}) {
  let stopped = false
  let timer
  let socket
  let delay = 350
  function connect() {
    if (stopped) return
    socket = new WebSocket(socketUrl(path))
    socket.onopen = () => { delay = 350; onConnection(socket) }
    socket.onmessage = event => onFrame(JSON.parse(event.data))
    socket.onclose = () => {
      if (stopped) return
      onConnection(null)
      timer = setTimeout(connect, delay)
      delay = Math.min(delay * 2, 5000)
    }
  }
  connect()
  return () => {
    stopped = true
    clearTimeout(timer)
    if (socket) socket.close()
    onConnection(null)
  }
}
