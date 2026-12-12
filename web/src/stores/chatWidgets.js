const kinds = {
  'kt.ask_text': 'ask_text', 'kt.card': 'card', 'kt.confirm': 'confirm', 'kt.selection': 'selection',
  'kt.progress': 'progress', 'kt.notification': 'notification',
}

const widgetFrames = new Set(['widget', 'widget_update', 'widget_close', 'widget_state', 'ui_reply_ack', 'ui_supersede'])
export const isWidgetFrame = frame => widgetFrames.has(frame.type)
export const widgetEventId = frame => frame.update_target ?? frame.widget_id ?? frame.ui_event_id
  ?? frame.payload?.event_id ?? frame.event_id

export const isWaitingPrompt = row => row.role === 'prompt' && ['pending', 'sending'].includes(row.state)
export const isToastOnly = row => row.kind === 'notification' && row.surface === 'toast' && !row.interactive

export function mergeWidget(row, incoming) {
  row.at = Math.min(row.at || incoming.at, incoming.at || row.at)
  if (incoming.specAt >= row.specAt) {
    row.spec = incoming.spec
    row.specAt = incoming.specAt
    if (incoming.role === 'widget') {
      row.title = incoming.title
    }
  }
  if (incoming.role === 'widget') {
    if (incoming.stateAt >= row.stateAt) {
      row.state = incoming.state
      row.stateAt = incoming.stateAt
    }
    row.closed ||= incoming.closed
    if (row.closed) row.awaiting = false
    return row
  }
  if (incoming.resolved && !row.resolved) {
    row.state = incoming.state
    row.reply = incoming.reply
    row.resolved = true
  }
  return row
}

function applyRichWidget(messages, row, frame, eventId, at) {
  const payload = frame.patch ?? frame.payload ?? frame
  if (frame.type === 'widget' && !frame.update_target) {
    const incoming = {
      id: `widget:${eventId}`, eventId, role: 'widget', renderer: payload.renderer,
      title: payload.title || '', spec: payload.spec || {}, surface: frame.surface || 'chat',
      at, specAt: at, state: payload.state || {}, stateAt: at, closed: false, awaiting: Boolean(payload.awaiting),
    }
    if (row) {
      if (typeof payload.awaiting === 'boolean') row.awaiting = payload.awaiting
      return mergeWidget(row, incoming)
    }
    messages.push(incoming)
    return messages.at(-1)
  }
  if (!row) return null
  if (frame.type === 'widget_close') {
    row.closed = true
    row.awaiting = false
  }
  if (payload.state && at >= row.stateAt) {
    row.state = frame.type === 'widget_state' ? payload.state : { ...row.state, ...payload.state }
    row.stateAt = at
  }
  if (!row.closed && typeof payload.awaiting === 'boolean') row.awaiting = payload.awaiting
  if ((payload.spec || payload.title != null) && at >= row.specAt) {
    row.spec = payload.spec ?? row.spec
    row.title = payload.title ?? row.title
    row.specAt = at
  }
  return row
}

// KT records opens and patches in different event shapes from the live stream.
export function applyWidgetFrame(messages, frame, at, { history = false, snapshot = false, recover = false } = {}) {
  const eventId = widgetEventId(frame)
  if (typeof eventId !== 'string' || !eventId) return null
  const widget = messages.find(message => message.id === `widget:${eventId}`)
  const renderer = frame.payload?.renderer ?? frame.renderer
  if (widget || renderer === 'kt.ui' || renderer === 'kt.app') return applyRichWidget(messages, widget, frame, eventId, at)
  if (frame.type === 'widget_state') return null
  const row = messages.find(message => message.id === `prompt:${eventId}`)
  if ((frame.type === 'widget' && frame.update_target) || frame.type === 'widget_update') {
    const patch = frame.patch ?? frame.payload
    if (row && patch?.spec && at >= row.specAt) {
      row.spec = patch.spec
      row.specAt = at
    }
    return row
  }

  if (frame.type === 'widget') {
    const kind = kinds[frame.payload?.renderer ?? frame.renderer]
    if (!kind) return null
    const interactive = Boolean(frame.interactive)
    const incoming = {
      id: `prompt:${eventId}`, eventId, role: 'prompt', kind, by: kind === 'card' ? 'Card' : 'Input requested',
      surface: frame.surface || 'chat', spec: frame.payload?.spec ?? frame.spec ?? {}, interactive,
      at, specAt: snapshot ? row?.specAt ?? 0 : at, state: interactive ? (history ? 'closed' : 'pending') : 'shown',
      reply: null, submission: null, resolved: false,
    }
    if (!row) {
      messages.push(incoming)
      return messages.at(-1)
    }
    mergeWidget(row, incoming)
    if (interactive && !history && !row.resolved && (recover || row.state === 'closed')) {
      row.state = 'pending'
      row.submission = null
    }
    return row
  }

  if (!row) return null
  if (frame.type === 'ui_reply_ack') {
    if (frame.status === 'accepted' && (!row.resolved || row.state === 'replied')) {
      row.state = 'replied'
      if (row.submission) {
        const { actionId, values } = row.submission
        row.reply = { actionId, values }
      }
      row.resolved = true
    } else if (frame.status === 'superseded' && !row.resolved) {
      row.state = 'superseded'
      row.resolved = true
    }
    row.submission = null
    return row
  }

  if (row.resolved) return row
  const reason = frame.payload?.reason ?? frame.reason
  row.state = frame.type === 'ui_supersede' || reason === 'superseded' ? 'superseded'
    : reason === 'timeout' ? 'timeout' : reason === 'replied' ? 'replied' : 'closed'
  const actionId = frame.payload?.action_id ?? frame.action_id
  if (row.state === 'replied' && actionId) row.reply = { actionId, values: {} }
  else row.submission = null
  row.resolved = true
  return row
}
