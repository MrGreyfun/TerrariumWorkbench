// The system prompt as one document, with the runtime sections after the source.

/**
 * The read-only parts that follow the source, in the order the model receives them.
 * `sections` is the adapter's `/system-prompt` payload.
 */
export function promptDocument(sections) {
  const locked = []
  const overridden = Boolean(sections?.overridden)
  // Older adapters sometimes returned the entire rendered prompt as the framework.
  const legacyCombined = sections?.framework_complete === undefined &&
    Boolean(sections?.base) && !sections?.text?.startsWith(sections.base)
  const framework = overridden || legacyCombined ? '' : sections?.framework
  if (framework) {
    locked.push({
      id: 'framework',
      title: 'Framework sections',
      flag: '',
      text: framework,
      ranges: sections.framework_ranges,
    })
  }
  const managed = sections?.managed_sections || (sections?.graph ? [{ owner: 'runtime-graph', text: sections.graph }] : [])
  for (const { owner, text } of managed) {
    if (owner === 'runtime-graph') {
      locked.push({
        id: 'graph', title: 'Graph topology', flag: 'Refreshed on topology changes', text,
      })
    } else {
      locked.push({
        id: `managed-${owner}`, title: owner === 'mcp' ? 'MCP tools' : owner, flag: '', text,
      })
    }
  }
  const appends = (sections?.appends || []).filter(Boolean)
  if (appends.length) {
    locked.push({ id: 'appends', title: 'Appended content', flag: '', text: appends.join('\n\n') })
  }
  return {
    locked,
    incomplete: !overridden && (legacyCombined || sections?.framework_complete === false),
    overridden,
  }
}
