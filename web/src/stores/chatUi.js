import { reactive } from 'vue'

export const clientHello = { type: 'client_hello', protocol: 1, renderers: { 'kt.ui': 1, 'kt.app': 1 } }

// KT keys inline blocks by the original assistant turn, branch and occurrence of
// the block hash. A snapshot or an unnumbered live reply may lack that address.
function addressFor(row, block) {
  if (!block || !/^\d+:\d+$/.test(row.turn)) return null
  const [ui_turn, ui_branch] = row.turn.split(':').map(Number)
  return ui_turn && ui_branch ? { ui_turn, ui_branch, block } : null
}

export function createChatUi(transmit, sendText) {
  const states = reactive(new Map())
  const local = reactive(new WeakMap())
  const pending = new Map()
  const errors = reactive(new Map())
  const sending = reactive(new Map())
  const unsynced = reactive(new Set())

  function flush(key) {
    const entry = pending.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    if (entry.row.closed || transmit(entry.frame)) {
      pending.delete(key)
      unsynced.delete(key)
    } else {
      unsynced.add(key)
    }
  }

  function schedule(row, key, frame) {
    const previous = pending.get(key)
    clearTimeout(previous?.timer)
    frame.state = { ...previous?.frame.state, ...frame.state }
    pending.set(key, { row, frame, timer: setTimeout(() => flush(key), 350) })
  }

  function restore(frame, at) {
    const { ui_turn, ui_branch, block, state } = frame
    if (!state || !block) return
    const key = `${ui_turn}:${ui_branch}:${block}`
    if (pending.has(key) || (states.get(key)?.at ?? -1) > at) return
    states.set(key, { at, state })
  }

  function stateFor(row, block) {
    if (row.role === 'widget') return row.state
    return local.get(row)?.[block] ?? states.get(`${row.turn}:${block}`)?.state
  }

  function setState(row, block, patch) {
    if (row.closed || !patch || typeof patch !== 'object') return
    const state = { ...stateFor(row, block), ...patch }
    if (row.role === 'widget') {
      row.state = state
      row.stateAt = Date.now()
      schedule(row, row.eventId, { type: 'widget_state', event_id: row.eventId, state: patch })
    } else if (block) {
      const address = addressFor(row, block)
      if (!address) {
        local.set(row, { ...local.get(row), [block]: state })
        return
      }
      const key = `${row.turn}:${block}`
      states.set(key, { at: Date.now(), state })
      schedule(row, key, { type: 'inline_ui_state', ...address, state: patch })
    }
  }

  function send(row, name, data, origin = 'renderer') {
    if (row.closed || !row.eventId || !name) return false
    flush(row.eventId)
    const sent = transmit({ type: 'widget_msg', event_id: row.eventId, name, data, origin })
    if (sent) {
      sending.set(row.eventId, (sending.get(row.eventId) || 0) + 1)
      errors.delete(row.eventId)
    } else errors.set(row.eventId, 'Disconnected. Try again after reconnecting.')
    return sent
  }

  function acknowledge(frame) {
    const id = frame.event_id
    if (frame.kind === 'message') {
      const remaining = (sending.get(id) || 1) - 1
      if (remaining) sending.set(id, remaining)
      else sending.delete(id)
    }
    if (frame.status === 'accepted') return
    if (frame.kind !== 'message') errors.set(id, 'Changes are available locally only.')
    else if (frame.status === 'rate_limited') errors.set(id, 'Too many messages. Wait a moment and try again.')
    else errors.set(id, 'Message was not delivered. The interaction may have ended.')
  }

  function disconnected() {
    // An action may already have reached its tool. Never send it twice.
    for (const id of sending.keys()) {
      errors.set(id, 'Delivery could not be confirmed. Check the conversation before sending again.')
    }
    sending.clear()
  }

  return {
    stateFor, setState, restore, send, acknowledge, disconnected, errors, sending, unsynced,
    localOnly: (row, block) => Boolean(block && local.get(row)?.[block]),
    say(text) {
      const message = String(text ?? '').trim()
      if (!message || message.startsWith('/')) return false
      return sendText(message)
    },
    flushPending() { for (const key of pending.keys()) flush(key) },
    dispose() {
      for (const entry of pending.values()) clearTimeout(entry.timer)
      pending.clear()
    },
  }
}
