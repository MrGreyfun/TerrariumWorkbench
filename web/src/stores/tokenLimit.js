export function parseTokenLimit(input) {
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?([km]?)$/i.exec(String(input).trim())
  if (!match) return null
  const [, whole, fraction = '', unit] = match
  const places = { k: 3, m: 6, '': 0 }[unit.toLowerCase()]
  if ((!unit && fraction) || fraction.replace(/0+$/, '').length > places) return null
  const value = Number(whole.replaceAll(',', '') + fraction.slice(0, places).padEnd(places, '0'))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}
