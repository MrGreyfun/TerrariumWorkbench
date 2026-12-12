import { applyWidgetFrame, isWidgetFrame, mergeWidget, widgetEventId } from './chatWidgets.js'

// KT can deliver the state or close on a newer page than the opening spec.
// Index per widget so loading older text does not replay the whole transcript.
export function createWidgetHistory() {
  const groups = new Map()

  function remember(frame, at) {
    const id = widgetEventId(frame)
    if (typeof id !== 'string' || !id) return
    if (!groups.has(id)) groups.set(id, new Map())
    const group = groups.get(id)
    // widget_state is a complete replacement. Keep only the newest snapshot.
    const key = frame.type === 'widget_state' ? 'state'
      : frame._history_key ?? `${frame.type}:${frame.event_id ?? id}:${at}`
    const previous = group.get(key)
    const order = typeof frame.event_id === 'number' ? frame.event_id : 0
    if (previous && (previous.at > at || (previous.at === at && previous.order >= order))) return
    group.set(key, { frame, at, order })
    return id
  }

  function replay(messages, id) {
    const group = groups.get(id)
    if (!group) return
    const ordered = [...group.values()].sort((a, b) => a.at - b.at || a.order - b.order)
    const existing = messages.find(row => row.eventId === id && ['prompt', 'widget'].includes(row.role))
    // A fresh live open may already be on screen, before the log contains it.
    const hasOpen = ordered.some(({ frame }) => frame.type === 'widget' && !frame.update_target)
    const rows = !hasOpen && existing ? [existing] : []
    for (const { frame, at } of ordered) applyWidgetFrame(rows, frame, at, { history: true })
    if (!rows.length || rows[0] === existing) return existing
    if (existing) return mergeWidget(existing, rows[0])
    messages.push(rows[0])
    return messages.at(-1)
  }

  function restore(chat, events, timestamp) {
    const changed = new Set()
    for (const frame of events) {
      if (!isWidgetFrame(frame)) continue
      const id = remember(frame, timestamp(frame.ts || frame.timestamp))
      if (id) changed.add(id)
    }
    for (const id of changed) {
      const row = replay(chat.messages, id)
      if (row?.role !== 'widget') continue
      if (row.closed) chat.waitingWidgets.delete(id)
      row.awaiting = chat.waitingWidgets.has(id)
    }
  }

  return { remember, replay, restore, clear: () => groups.clear() }
}

// Waiting for a tool reply is transient. A live wait/close that overtook the
// turn-state request takes precedence over that request's snapshot.
export function reconcileWaits(chat, snapshot, settled) {
  if (!Array.isArray(snapshot)) return
  const waiting = new Map(snapshot.filter(item => item?.event_id).map(item => [item.event_id, item.title]))
  for (const id of chat.waitingWidgets.keys()) {
    if (!waiting.has(id) && !settled(id)) chat.waitingWidgets.delete(id)
  }
  for (const [id, title] of waiting) {
    if (!settled(id)) chat.waitingWidgets.set(id, title || 'Interactive')
  }
  for (const row of chat.messages) {
    if (row.role !== 'widget') continue
    if (row.closed) chat.waitingWidgets.delete(row.eventId)
    row.awaiting = chat.waitingWidgets.has(row.eventId)
  }
}

export function updateWait(chat, row, frame) {
  const id = widgetEventId(frame)
  const payload = frame.patch ?? frame.payload ?? frame
  if (row?.closed || frame.type === 'widget_close' || payload.awaiting === false) {
    chat.waitingWidgets.delete(id)
  } else if (payload.awaiting === true || chat.waitingWidgets.has(id)) {
    chat.waitingWidgets.set(id, row?.title || payload.title || chat.waitingWidgets.get(id) || 'Interactive')
  }
  if (row?.role === 'widget') row.awaiting = chat.waitingWidgets.has(id)
}
