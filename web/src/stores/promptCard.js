// How a prompt card lays out its actions, and what it shows once it is no longer waiting.
const MAX_ROW_ACTIONS = 4
const MAX_ROW_WIDTH = 28
// Hangul, CJK radicals and symbols, kana, CJK ideographs, compatibility forms and full-width forms.
const WIDE_RANGES = [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6]]

// Full-width characters count double, so the limit is about fourteen Chinese characters.
function labelWidth(label) {
  let width = 0
  for (const char of String(label ?? '')) {
    const code = char.codePointAt(0)
    width += WIDE_RANGES.some(([from, to]) => code >= from && code <= to) ? 2 : 1
  }
  return width
}

// A row of buttons while the labels are short, a list of full-width rows once any label is long
// or there are many of them.
export function cardActions(actions) {
  const items = (actions || []).map((action, index) => {
    const label = String(action.label || action.id || '')
    return { id: action.id, label, style: action.style || 'secondary', url: action.url, index: index + 1, title: label }
  })
  const stacked = items.length > MAX_ROW_ACTIONS || items.some(item => labelWidth(item.label) > MAX_ROW_WIDTH)
  return { stacked, items }
}

export function selectedOptions(spec, selection = spec.default) {
  const ids = new Set((spec.options || []).map(option => option.id))
  if (!spec.multi) return ids.has(selection) ? selection : ''
  return Array.isArray(selection) ? [...new Set(selection.filter(id => ids.has(id)))] : []
}

export function progressPercent(spec) {
  if (spec.complete) return 100
  if (spec.indeterminate || !Number.isFinite(spec.value) || !(spec.max > 0)) return undefined
  return Math.max(0, Math.min(100, Math.round(spec.value * 100 / spec.max)))
}

// What a resolved prompt keeps on screen: the choice that was made, or the state that ended it.
export function promptResult(prompt) {
  const { state, reply, interactive, kind } = prompt
  if (state === 'timeout') return { status: 'Timed out', choice: '' }
  if (state === 'superseded') return { status: 'Answered elsewhere', choice: '' }
  if (state === 'closed' && interactive) return { status: 'No longer waiting', choice: '' }
  if (state === 'sending') return { status: 'Sending…', choice: '' }
  if (state !== 'replied') return { status: '', choice: '' }
  if (reply?.values?.text) return { status: '', choice: String(reply.values.text) }
  // The log keeps which action was chosen, not what was typed.
  if (['card', 'confirm'].includes(kind) && reply?.actionId && reply.actionId !== 'cancel') {
    const actions = kind === 'card' ? prompt.spec?.actions : prompt.spec?.options
    const action = actions?.find(item => item.id === reply.actionId)
    return { status: '', choice: String(action?.label || reply.actionId) }
  }
  if (kind === 'notification' && reply?.actionId) return { status: '', choice: prompt.spec?.action?.label || reply.actionId }
  if (kind === 'selection' && reply?.values?.selected) {
    const selected = [reply.values.selected].flat()
    return { status: '', choice: selected.map(id => prompt.spec?.options?.find(item => item.id === id)?.label || id).join(', ') }
  }
  return { status: reply?.actionId === 'cancel' ? 'Cancelled' : 'Answered', choice: '' }
}
