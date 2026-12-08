// JSON text helpers for the trajectory inspector: tool arguments arrive either parsed or as a JSON string.

/** Pretty-printed JSON for a payload value; a string that is not JSON is shown the way it was recorded. */
export function formatJson(value) {
  if (typeof value === 'string') {
    try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value }
  }
  return JSON.stringify(value, null, 2) ?? ''
}

const BOUNDARY = /[\s,:[{\]}]/
// A string shorter than this is not worth cutting into: the preview would only show its opening quote.
const MIN_STRING = 8

/**
 * Cut JSON text to a limit without splitting a token, so a preview never ends inside a number or an escape pair.
 * The caller appends the ellipsis, which keeps the text itself free of characters the highlighter rejects.
 */
export function clipJson(text, limit) {
  const source = String(text ?? '')
  if (source.length <= limit) return { text: source, truncated: false }
  let inString = false
  let escaped = false
  let stringStart = 0
  let boundary = 0
  for (let index = 0; index < limit; index++) {
    const char = source[index]
    if (!inString) {
      if (char === '"') { inString = true; stringStart = index }
      else if (BOUNDARY.test(char)) boundary = index + 1
    } else if (escaped) escaped = false
    else if (char === '\\') escaped = true
    else if (char === '"') { inString = false; boundary = index + 1 }
  }
  const inside = inString && limit - stringStart > MIN_STRING
  const cut = inside ? (escaped ? limit - 1 : limit) : boundary || limit
  return { text: source.slice(0, cut).trimEnd(), truncated: true }
}
