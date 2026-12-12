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

  function flush(key) {
    const entry = pending.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    if (transmit(entry.frame)) pending.delete(key)
  }

  function schedule(key, frame) {
    const previous = pending.get(key)
    clearTimeout(previous?.timer)
    frame.state = { ...previous?.frame.state, ...frame.state }
    pending.set(key, { frame, timer: setTimeout(() => flush(key), 350) })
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
      schedule(row.eventId, { type: 'widget_state', event_id: row.eventId, state: patch })
    } else if (block) {
      const address = addressFor(row, block)
      if (!address) {
        local.set(row, { ...local.get(row), [block]: state })
        return
      }
      const key = `${row.turn}:${block}`
      states.set(key, { at: Date.now(), state })
      schedule(key, { type: 'inline_ui_state', ...address, state: patch })
    }
  }

  function send(row, name, data, origin = 'renderer') {
    if (row.closed || !row.eventId || !name) return false
    flush(row.eventId)
    const sent = transmit({ type: 'widget_msg', event_id: row.eventId, name, data, origin })
    if (sent) errors.delete(row.eventId)
    else errors.set(row.eventId, 'Disconnected. Try again after reconnecting.')
    return sent
  }

  function acknowledge(frame) {
    if (frame.status === 'accepted') errors.delete(frame.event_id)
    else errors.set(frame.event_id, frame.kind === 'message'
      ? 'Message was not delivered. The interaction may have ended.'
      : 'Changes are available locally only.')
  }

  return {
    stateFor, setState, restore, send, acknowledge, errors,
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
