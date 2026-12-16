import { request, requestResponse } from './kt.js'

const base = '/api/settings'
export const defaultModelPath = base + '/default-model'
export const modelId = row => `${row.provider}/${row.name}`
export const baseModelId = selector => selector.split('@', 1)[0]
export const isCreaturePresetName = name => /^workbench-[0-9a-f]{20}$/.test(name)
const encode = encodeURIComponent

function legacyDiscoveryRow(row, visiblePresets) {
  const names = row.preset_choices?.length ? row.preset_choices : [row.preset?.name]
  const visible = names.filter(name => !isCreaturePresetName(name) || visiblePresets.some(preset => preset.name === name))
  if (visible.length === names.length) return row

  // KT can return Creature overrides in place of the shipped presets for the same model.
  const choices = visible.length ? visible : visiblePresets.filter(preset => preset.model === row.id).map(preset => preset.name)
  if (choices.length) return { ...row, preset_choices: choices }

  // When the only match is an override, use provider limits for a fresh named preset.
  const preset = isCreaturePresetName(row.preset?.name)
    ? { name: row.id.replaceAll(/[/@]/g, '-'), model: row.id, max_context: row.max_context,
        max_output: row.max_output, context_window: row.context_window }
    : row.preset
  return { ...row, preset, preset_choices: [], has_preset: false, createNamedPreset: true }
}

export function createSettingsApi(getToken) {
  const options = (method, body, signal) => {
    const token = getToken()
    return { method, body, signal, headers: token ? { 'X-Admin-Token': token } : undefined }
  }
  const kt = (path, method, body) => request(base + path, options(method, body))
  let useKtDiscovery = false
  return {
    backends: () => kt('/backends'),
    types: () => kt('/backend-types'),
    keys: () => kt('/keys'),
    nativeTools: () => kt('/native-tools'),
    saveBackend: body => kt('/backends', 'POST', body),
    deleteBackend: name => kt(`/backends/${encode(name)}`, 'DELETE'),
    saveKey: (provider, key) => kt('/keys', 'POST', { provider, key }),
    removeKey: provider => kt(`/keys/${encode(provider)}`, 'DELETE'),
    async discover(provider, refresh, visiblePresets = []) {
      if (provider === 'google-antigravity') return kt('/antigravity-models', 'POST')
      const path = `/backends/${encode(provider)}/models${refresh ? '?refresh=true' : ''}`
      if (!useKtDiscovery) {
        try {
          return await request('/api/workbench/settings' + path, options('POST'))
        } catch (error) {
          if (error.status !== 404 || error.message !== 'Not Found') throw error
          useKtDiscovery = true
        }
      }
      const result = await kt(path, 'POST')
      return { ...result, models: result.models.map(row => legacyDiscoveryRow(row, visiblePresets)) }
    },
    status: kind => kt(`/${kind}-status`),
    usage: kind => kt(`/${kind}-usage`),
    refreshAntigravity: () => kt('/antigravity-refresh', 'POST'),
    models: () => request('/api/catalog/models'),
    presetOptions: () => request('/api/workbench/settings/preset-options', options()),
    defaultModel: () => kt('/default-model'),
    setDefault: name => /[@,]speed=normal(?:,|$)/.test(name)
      ? request('/api/workbench/settings/normal-default', options('POST', { model: name }))
      : kt('/default-model', 'POST', { name }),
    saveProfile: body => request('/api/workbench/settings/profiles', options('POST', body)),
    removeProfile: (provider, name) => kt(`/profiles/${encode(provider)}/${encode(name)}`, 'DELETE'),
    testModel: model => request('/api/workbench/settings/test-model', options('POST', { model })),
    async codexLogin(signal, onEvent) {
      const response = await requestResponse(base + '/codex-login-stream', options('POST', {}, signal))
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      try {
        for (;;) {
          const { value, done } = await reader.read()
          pending += decoder.decode(value, { stream: !done })
          const lines = pending.split('\n')
          pending = lines.pop()
          if (done && pending.trim()) lines.push(pending)
          for (const line of lines) {
            if (!line.trim()) continue
            const event = JSON.parse(line)
            if (event.event === 'error') throw new Error('Codex sign-in failed. Start a new sign-in to try again.')
            onEvent(event)
            if (event.event === 'completed') return
          }
          if (done) throw new Error('Codex sign-in ended before completion.')
        }
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    },
  }
}
