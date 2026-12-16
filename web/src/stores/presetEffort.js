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
      Object.defineProperty(choices, key, { value: { [path]: key }, enumerable: true, configurable: true })
    } else {
      delete choices[key]
      if (current === key) select('')
    }
    if (Object.keys(choices).length) groups[group] = choices
    else delete groups[group]
    editor.advanced.variation_groups = JSON.stringify(groups, null, 2)
    return true
  }
  return { editable, options, current, group, path, select, update }
}
