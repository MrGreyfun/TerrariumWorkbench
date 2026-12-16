import { variationChoices } from './modelReasoning.js'

function object(text) {
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* The advanced editor may contain incomplete JSON. */ }
  return null
}

export function presetEffort(editor, previous = {}) {
  const groups = object(editor.advanced.variation_groups)
  const body = object(editor.advanced.extra_body)
  const keys = ['reasoning', 'thinking', 'effort'].filter(key => groups && Object.hasOwn(groups, key))
  const group = keys[0] || previous.group || 'reasoning'
  const choices = groups?.[group] || {}
  const options = Object.keys(choices)
  const path = options.length ? Object.keys(choices[options[0]] || {})[0] : previous.path || 'reasoning_effort'
  const simple = groups && body && keys.length <= 1 && !Array.isArray(choices)
    && ['reasoning_effort', 'extra_body.reasoning_effort', 'extra_body.reasoning.effort', 'extra_body.output_config.effort'].includes(path)
    && options.every(key => Object.keys(choices[key] || {}).length === 1 && choices[key][path] === key)
  const nested = path?.startsWith('extra_body.')
  const root = nested ? body : editor
  const parts = nested ? path.split('.').slice(1) : [path]
  const current = parts.reduce((obj, key) => obj?.[key], root) ?? ''
  const editable = simple && (parts.length === 1 || root[parts[0]] == null
    || (typeof root[parts[0]] === 'object' && !Array.isArray(root[parts[0]])))

  function select(value) {
    if (!editable) return
    if (!nested) editor.reasoning_effort = value
    else {
      const target = parts.length === 1 ? body : (body[parts[0]] ??= {})
      if (value) target[parts.at(-1)] = value
      else {
        delete target[parts.at(-1)]
        if (target !== body && !Object.keys(target).length) delete body[parts[0]]
      }
      editor.advanced.extra_body = JSON.stringify(body, null, 2)
    }
  }
  function update(key, add) {
    if (!editable || Object.hasOwn(choices, key) === add) return false
    if (add) {
      if (!key.trim() || /[@,=]/.test(key)) return false
      groups[group] = { ...choices, [key]: { [path]: key } }
    } else {
      delete choices[key]
      if (current === key) select('')
      if (!Object.keys(choices).length) delete groups[group]
    }
    editor.advanced.variation_groups = JSON.stringify(groups, null, 2)
    return true
  }
  return { editable, options, current, group, path, select, update }
}

function providerTierPath(provider) {
  if (provider.backend_type === 'codex' || provider.name === 'codex') return 'service_tier'
  const endpoint = provider.base_url?.replace(/\/+$/, '')
  if (provider.name === 'openai' || (provider.backend_type === 'openai' && endpoint === 'https://api.openai.com/v1')) {
    return 'extra_body.service_tier'
  }
}

export function presetSpeed(editor, provider, previousPath) {
  const groups = object(editor.advanced.variation_groups)
  const body = object(editor.advanced.extra_body)
  const speed = groups?.speed
  const supported = Boolean(speed?.fast)
  const path = supported ? Object.keys(speed.fast)[0] : previousPath || providerTierPath(provider)
  const nested = path === 'extra_body.service_tier'
  const tier = nested ? body?.service_tier : editor.service_tier
  const otherTier = nested ? editor.service_tier : body?.service_tier
  // Never replace a provider-specific patch or an unrelated service tier.
  const standard = supported && Object.keys(speed).every(key => key === 'fast' || key === 'normal')
    && (!Object.hasOwn(speed, 'normal') || (speed.normal && Object.keys(speed.normal).length === 0))
    && Object.keys(speed.fast).length === 1 && speed.fast[path] === 'priority'
  const editable = Boolean(groups && body && (nested || path === 'service_tier')
    && (speed === undefined || standard) && !otherTier && (!tier || tier === 'priority'))

  function select(fast) {
    if (!editable || !supported) return
    if (nested) {
      if (fast) body.service_tier = 'priority'
      else delete body.service_tier
      editor.advanced.extra_body = JSON.stringify(body, null, 2)
    } else editor.service_tier = fast ? 'priority' : ''
    // A preset defaulting to fast needs an explicit way to return to normal.
    if (fast && !speed.normal) {
      speed.normal = {}
      editor.advanced.variation_groups = JSON.stringify(groups, null, 2)
    }
  }

  function setSupported(enabled) {
    if (!editable || supported === enabled) return
    if (enabled) groups.speed = { normal: {}, fast: { [path]: 'priority' } }
    else {
      select(false)
      delete groups.speed
    }
    editor.advanced.variation_groups = JSON.stringify(groups, null, 2)
  }
  return { editable, supported, path, fast: supported && tier === 'priority', select, setSupported }
}

// Only fold the options that the visual editor can represent without loss.
export function importDefaultChoices(editor, provider, selector) {
  const choices = variationChoices(selector, { variation_groups: object(editor.advanced.variation_groups) })
  const groups = []
  const effort = presetEffort(editor)
  if (effort.editable && effort.options.includes(choices[effort.group])) {
    effort.select(choices[effort.group])
    groups.push(effort.group)
  }
  const speed = presetSpeed(editor, provider)
  if (speed.editable && speed.supported && ['normal', 'fast'].includes(choices.speed)) {
    speed.select(choices.speed === 'fast')
    groups.push('speed')
  }
  return groups.length ? { selector, groups } : undefined
}
