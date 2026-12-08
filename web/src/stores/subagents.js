// Draft handling for the custom sub-agent form. The adapter validates again; these checks give the same answer sooner.
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/

/** The form state for a listed sub-agent, or a blank one. */
export function subagentForm(subagent) {
  return {
    name: subagent?.name || '',
    description: subagent?.description || '',
    tools: [...(subagent?.tools || [])],
    can_modify: Boolean(subagent?.can_modify),
    interactive: Boolean(subagent?.interactive),
    system_prompt: subagent?.system_prompt || '',
  }
}

/** The request body for a form. */
export function subagentBody(form) {
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    tools: [...form.tools],
    can_modify: Boolean(form.can_modify),
    interactive: Boolean(form.interactive),
    system_prompt: form.system_prompt.trim(),
  }
}

/** The first problem with a draft, or '' when the adapter would accept it. */
export function subagentProblem(body, { existing = [], loaded = [], replacing = null }) {
  if (!NAME.test(body.name)) return 'Use letters, digits and underscores for the name, starting with a letter or underscore.'
  if (!replacing && existing.includes(body.name)) return `A sub-agent named ${body.name} already exists.`
  if (!body.description) return 'Describe what the sub-agent does.'
  const missing = body.tools.filter(tool => !loaded.includes(tool))
  if (missing.length) return `These tools are not loaded on this Creature: ${missing.join(', ')}.`
  return ''
}
