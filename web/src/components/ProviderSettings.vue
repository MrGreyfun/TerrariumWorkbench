<script setup>
import { computed, inject, onBeforeUnmount, ref } from 'vue'
import ModelSettings from './ModelSettings.vue'
import ProviderConnectionForm from './ProviderConnectionForm.vue'

const props = defineProps({
  provider: Object, types: Array, tools: Array, options: Object, existingNames: Array,
  currentDefault: String, configuredDefault: String, initialSection: String,
})
const emit = defineEmits(['saved', 'cancel', 'removed'])
const { api, run, reload, busy } = inject('globalSettings')
const section = ref(props.provider?.source === 'missing' ? 'models' : props.initialSection)
const editor = ref(null)
const key = ref('')
const editingKey = ref(false)
const status = ref(null)
const usage = ref(null)
const device = ref(null)
const login = ref(null)
const confirming = ref('')

const labels = {
  openai: 'OpenAI Chat Completions', anthropic: 'Anthropic Messages',
  codex: 'OpenAI Responses', 'grok-subscription': 'Grok subscription',
  'google-antigravity': 'Google Antigravity',
}
const credentials = computed(() => props.provider?.key)
const oauth = computed(() => {
  const row = props.provider
  if (!row) return ''
  if (row.backend_type === 'codex' && !row.base_url) return 'codex'
  if (row.backend_type === 'google-antigravity') return 'antigravity'
  if (row.backend_type === 'grok-subscription') return 'grok'
  return ''
})
const canDelete = computed(() => props.provider?.source === 'user')
const canEdit = computed(() => canDelete.value || (props.provider?.name === 'qwen' && props.provider?.built_in))
const canKey = computed(() => !oauth.value && !['external', 'none'].includes(props.provider?.credentials))
const usageLabel = computed(() => usage.value?.status?.replaceAll('_', ' '))

onBeforeUnmount(cancelLogin)

if (!props.provider) edit()
else if (!props.provider.ready && !oauth.value && canKey.value) editingKey.value = true

function reloadConnection() {
  return Promise.all([reload('providers'), reload('models')])
}

function edit(row) {
  editingKey.value = false
  confirming.value = ''
  const workspace = /^https:\/\/([a-z0-9-]+)\.([a-z0-9-]+)\.maas\.aliyuncs\.com\//.exec(row?.base_url || '')
  editor.value = {
    existing: Boolean(row),
    name: row?.name || '',
    backend_type: row?.backend_type || props.types.find(item => item.name === 'openai')?.name || '',
    base_url: row?.base_url || '',
    api_key_env: row?.api_key_env || '',
    provider_name: row?.provider_name || '',
    provider_native_tools: [...(row?.provider_native_tools || [])],
    qwenPreset: row?.name === 'qwen' && row.built_in,
    qwenRegion: workspace?.[2] || 'us-east-1',
    qwenWorkspace: workspace?.[1] || '',
  }
}

function saveBackend() {
  return run(async () => {
    const { existing, qwenPreset, qwenRegion, qwenWorkspace, ...draft } = editor.value
    const name = draft.name.trim()
    if (!existing && props.existingNames.includes(name)) throw new Error('A provider with this name already exists.')
    let url = draft.base_url.trim()
    if (qwenPreset) {
      if (qwenRegion !== 'us-east-1' && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(qwenWorkspace)) {
        throw new Error('Enter a valid Model Studio workspace ID.')
      }
      const host = qwenRegion === 'us-east-1' ? 'dashscope-us.aliyuncs.com' : `${qwenWorkspace}.${qwenRegion}.maas.aliyuncs.com`
      url = `https://${host}/compatible-mode/v1`
    }
    await api.saveBackend({
      ...draft, name, base_url: url, api_key_env: draft.api_key_env.trim(), provider_name: draft.provider_name.trim(),
    })
    await reloadConnection()
    editor.value = null
    if (!existing) emit('saved', name)
    return 'Provider saved.'
  })
}

function saveKey() {
  return run(async () => {
    await api.saveKey(props.provider.name, key.value.trim())
    key.value = ''
    editingKey.value = false
    await reloadConnection()
    return 'API key saved.'
  })
}

function remove() {
  return run(async () => {
    const removeProvider = confirming.value === 'provider'
    if (removeProvider) await api.deleteBackend(props.provider.name)
    else await api.removeKey(props.provider.name)
    confirming.value = ''
    await reloadConnection()
    if (removeProvider) emit('removed')
    return 'Removed.'
  })
}

function checkStatus(refresh = false) {
  return run(async () => {
    status.value = refresh ? await api.refreshAntigravity() : await api.status(oauth.value)
    await reloadConnection()
  })
}

function loadUsage() {
  return run(async () => { usage.value = await api.usage(oauth.value) })
}

function cancelLogin() {
  login.value?.abort()
  login.value = null
  device.value = null
}

function signIn() {
  return run(async () => {
    const controller = new AbortController()
    login.value = controller
    try {
      await api.codexLogin(controller.signal, event => {
        if (event.event === 'device_code') device.value = event
      })
      status.value = await api.status('codex')
      await reloadConnection()
      return 'Codex is signed in.'
    } finally {
      cancelLogin()
    }
  })
}

const usageRows = computed(() => {
  const data = usage.value
  if (!data) return []
  const rows = []
  function collect(value, path) {
    if (Array.isArray(value)) {
      value.forEach((item, index) => collect(item, [...path, item?.label || item?.limit_name || item?.name || String(index + 1)]))
    } else if (value && typeof value === 'object') {
      for (const [field, next] of Object.entries(value)) collect(next, [...path, field])
    } else if (value != null && value !== '' && !['status', 'source', 'label', 'limit_name', 'name'].includes(path.at(-1))) {
      rows.push({ label: path.join(' · ').replaceAll('_', ' '), value: String(value) })
    }
  }
  collect(data, [])
  return rows
})
</script>

<template>
  <ProviderConnectionForm v-if="!provider && editor" class="provider-settings-surface"
    :editor="editor" :types="types" :tools="tools" :labels="labels" :busy="busy" @save="saveBackend" @cancel="emit('cancel')" />
  <template v-else-if="provider">
    <div v-if="!['credential', 'missing'].includes(provider.source)" class="provider-switch" role="group" aria-label="Provider settings">
      <button type="button" :aria-pressed="section === 'models'" :disabled="busy" @click="section = 'models'">Models ({{ provider.models.length }})</button>
      <button type="button" :aria-pressed="section === 'connection'" :disabled="busy" @click="section = 'connection'">Connection</button>
    </div>
    <section v-if="provider.source !== 'missing'" v-show="section === 'connection'" class="form-stack provider-settings-surface">
      <h4>Credentials</h4>
      <div v-if="oauth" class="form-stack">
        <p v-if="oauth === 'antigravity'">Sign in with the official agy CLI on the KT host, then check status here.</p>
        <p v-if="oauth === 'grok'">Sign in with the Grok CLI or OpenCode on the KT host, then check status here.</p>
        <p v-if="status" role="status">{{ status.state || status.status || ((status.logged_in ?? status.available ?? status.authenticated) ? 'Signed in' : 'Sign-in required') }}</p>
        <p v-else>Check the sign-in status on the KT host.</p>
        <div v-if="login" class="preview">
          <template v-if="device">
            <a v-if="/^https:\/\//i.test(device.verification_url || '')" :href="device.verification_url" target="_blank" rel="noopener noreferrer">Open sign-in page</a>
            <p>Device code <strong>{{ device.user_code }}</strong></p>
          </template>
          <p v-else role="status">Requesting device code…</p>
          <button type="button" @click="cancelLogin">Cancel sign-in</button>
        </div>
        <div class="global-settings-actions">
          <button v-if="oauth === 'codex' && !login" type="button" :disabled="busy" @click="signIn">Sign in</button>
          <button type="button" :disabled="busy" @click="checkStatus()">Check status</button>
          <button v-if="oauth === 'antigravity' && status?.refresh_available" type="button" :disabled="busy" @click="checkStatus(true)">Refresh credentials</button>
          <button type="button" :disabled="busy" @click="loadUsage">Check usage</button>
        </div>
        <template v-if="usage">
          <h4>Usage and limits</h4>
          <p v-if="usageLabel">{{ usageLabel }}</p>
          <dl v-if="usageRows.length" class="global-settings-data">
            <template v-for="row in usageRows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></template>
          </dl>
          <p v-else>No usage information returned.</p>
        </template>
      </div>
      <div v-else-if="canKey" class="form-stack">
        <p>{{ (credentials?.has_key || provider.has_token) ? 'API key configured' : 'API key required' }}
          <template v-if="credentials?.masked_key"> · {{ credentials.masked_key }}</template>
          <template v-if="credentials?.env_var"> · Environment: {{ credentials.env_var }}</template>
        </p>
        <form v-if="editingKey" class="form-stack" @submit.prevent="saveKey">
          <label>API key<input v-model="key" type="password" autocomplete="off" required /></label>
          <div class="global-settings-actions">
            <button type="submit" class="primary" :disabled="busy || !key.trim()">Save key</button>
            <button type="button" :disabled="busy" @click="key = ''; editingKey = false">Cancel</button>
          </div>
        </form>
        <div v-else class="global-settings-actions">
          <button type="button" :disabled="busy" @click="editingKey = true">Set API key</button>
          <button v-if="credentials?.masked_key" type="button" :disabled="busy" @click="confirming = 'key'">Remove saved key</button>
        </div>
      </div>
      <p v-else>{{ provider.credentials === 'none' ? 'No credentials required.' : 'Credentials are managed by the installed package.' }}</p>
      <section v-if="provider.source !== 'credential'" class="form-stack provider-section">
        <h4>Connection</h4>
        <p>{{ labels[provider.backend_type] || provider.backend_type }}<template v-if="provider.base_url"> · {{ provider.base_url }}</template></p>
        <ProviderConnectionForm v-if="editor?.existing" :editor="editor" :types="types" :tools="tools" :labels="labels" :busy="busy"
          @save="saveBackend" @cancel="editor = null" />
        <div v-else-if="canEdit || canDelete" class="global-settings-actions">
          <button v-if="canEdit" type="button" :disabled="busy" @click="edit(provider)">Edit connection</button>
          <button v-if="canDelete" type="button" :disabled="busy" @click="confirming = 'provider'">Remove provider</button>
        </div>
      </section>
      <div v-if="confirming" class="preview">
        <p>Remove the {{ confirming === 'key' ? 'saved API key for' : 'connection for' }} <strong>{{ provider.name }}</strong>?</p>
        <div class="global-settings-actions">
          <button type="button" :disabled="busy" @click="remove">Remove</button>
          <button type="button" :disabled="busy" @click="confirming = ''">Cancel</button>
        </div>
      </div>
    </section>
    <ModelSettings v-if="provider.source !== 'credential'" v-show="section === 'models'" :provider="provider" :models="provider.models"
      :types="types" :options="options" :current-default="currentDefault" :configured-default="configuredDefault" />
  </template>
</template>
