// Loaded tools grouped by where they come from, in the order KT lists its origin kinds.
const ORIGINS = { builtin: 'Built-in', package: 'Package', custom: 'Custom', plugin: 'Plugin', mcp: 'MCP', runtime: 'Runtime' }
const ORDER = Object.keys(ORIGINS)

export function toolCounts(tools, enabled) {
  const on = tools.filter(tool => enabled[tool.name]).length
  return { on, off: tools.length - on }
}

/** Tools matching `query` in their name or description, grouped by origin. */
export function toolGroups(tools, query = '') {
  const needle = query.trim().toLowerCase()
  const groups = new Map()
  for (const tool of tools) {
    if (needle && !`${tool.name} ${tool.description || ''}`.toLowerCase().includes(needle)) continue
    const kind = ORIGINS[tool.origin?.kind] ? tool.origin.kind : 'builtin'
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind).push(tool)
  }
  return ORDER.filter(kind => groups.has(kind)).map(kind => ({ kind, label: ORIGINS[kind], tools: groups.get(kind) }))
}
