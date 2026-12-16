export function modelBase(selector) {
  return selector?.split('@', 1)[0] || ''
}

export function effortLabel(option) {
  if (!option) return 'Model default'
  return option.toLowerCase() === 'xhigh' ? 'Extra High' : option[0].toUpperCase() + option.slice(1)
}

export function modelChoices(catalog, selector, fallbackName) {
  const choices = catalog.filter(item => !item.name.startsWith('workbench-'))
    .map(item => ({ ...item, value: `${item.provider}/${item.name}` }))
  const selected = modelBase(selector)
  return selected && !choices.some(item => item.value === selected)
    ? [{ name: fallbackName || selected.split('/').at(-1), provider: '', value: selected }, ...choices]
    : choices
}

export function findPreset(catalog, selector) {
  const name = modelBase(selector)
  const matches = catalog.filter(model => `${model.provider}/${model.name}` === name || model.name === name)
  return matches.length === 1 ? matches[0] : null
}

export function reasoningControl(catalog, selector) {
  const preset = findPreset(catalog, selector)
  const groups = preset?.variation_groups || {}
  const group = ['reasoning', 'thinking', 'effort'].find(key => Object.keys(groups[key] || {}).length)
  if (!group) return null

  const patches = groups[group]
  const options = Object.keys(patches)
  const defaultOption = preset.selected_variations?.[group] || options.find(option => {
    const fields = Object.entries(patches[option])
    return fields.length && fields.every(([path, value]) =>
      path.split('.').reduce((current, key) => current?.[key], preset) === value,
    )
  }) || ''
  return { group, options, patches, defaultOption }
}

function selections(selector) {
  const separator = selector?.indexOf('@') ?? -1
  return separator < 0 ? [] : selector.slice(separator + 1).split(',').map(value => value.trim()).filter(Boolean)
}

export function variationChoices(selector, preset) {
  const groups = preset?.variation_groups || {}
  const choices = {}
  for (const part of selections(selector)) {
    const [key, value] = part.split('=').map(item => item.trim())
    if (value) choices[key] = value
    else {
      const group = Object.keys(groups).find(name => Object.hasOwn(groups[name], key))
      if (group) choices[group] = key
    }
  }
  return choices
}

export function speedControl(preset, choice) {
  const speed = preset?.variation_groups?.speed
  if (!speed?.fast || Object.keys(speed).some(key => !['fast', 'normal'].includes(key))) return null
  const priority = [preset.service_tier, preset.extra_body?.service_tier].includes('priority')
  if (priority && !speed.normal) return null
  const fast = choice ? choice === 'fast' : priority
  return { fast, next: fast ? (priority ? 'normal' : '') : 'fast' }
}

export function withSpeed(selector, next) {
  const choices = selections(selector).filter(item => !/^speed\s*=|^(fast|normal)$/.test(item))
  if (next) choices.push('speed=' + next)
  return modelBase(selector) + (choices.length ? '@' + choices.join(',') : '')
}

function belongsToControl(selection, control) {
  return selection.startsWith(`${control.group}=`) || control.options.includes(selection)
}

export function selectedReasoning(selector, control, legacyEffort) {
  if (!control) return ''
  const override = legacyEffort && control.options.find(option => control.patches[option].reasoning_effort === legacyEffort)
  if (override) return override
  const selected = selections(selector).find(option => belongsToControl(option, control))?.split('=').at(-1)
  return control.options.includes(selected) ? selected : ''
}

export function displayedReasoning(selector, control, legacyEffort) {
  return selectedReasoning(selector, control, legacyEffort) || (!legacyEffort && control?.defaultOption) || ''
}

export function withReasoningChoice(selector, control, option) {
  if (!control) return selector
  const choices = selections(selector).filter(choice => !belongsToControl(choice, control))
  if (control.options.includes(option)) choices.push(`${control.group}=${option}`)
  return choices.length ? `${modelBase(selector)}@${choices.join(',')}` : modelBase(selector)
}
