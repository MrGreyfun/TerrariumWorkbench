export function slashMatches(draft, inventory) {
  const query = /^\/([\w-]*)$/.exec(draft)?.[1].toLowerCase()
  if (query == null || !inventory) return []
  const skills = inventory.skills.filter(skill => skill.enabled && !skill.invocation_blocked)
  const seen = new Set()
  return [...inventory.commands, ...skills].filter(item => {
    const name = item.name.toLowerCase()
    if (seen.has(name)) return false
    seen.add(name)
    return [name, ...(item.aliases || [])].some(alias => alias.toLowerCase().startsWith(query))
  })
}
