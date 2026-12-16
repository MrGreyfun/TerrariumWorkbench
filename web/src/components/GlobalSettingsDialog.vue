<script setup>
import { nextTick, onMounted, onUnmounted, provide, reactive, ref } from 'vue'
import { request } from '../api/kt.js'
import { createSettingsApi } from '../api/settings.js'
import { preferences } from '../stores/preferences.js'
import { modelCatalog } from '../stores/modelCatalog.js'
import { version as workbenchVersion } from '../../package.json'
import ModelsPanel from './ModelsPanel.vue'
import UiIcon from './UiIcon.vue'

const emit = defineEmits(['close'])
const dialog = ref()
const tabs = ['Models', 'Preferences', 'Diagnostics']
const tab = ref('Models')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const token = ref('')
const tokenDraft = ref('')
const needsAdmin = ref(false)
const modelTabReady = ref(false)
const state = reactive({
  backends: [], keys: [], types: [], tools: [], models: [], options: {}, currentDefault: '', configuredDefault: '',
  diagnostics: null,
})
const api = createSettingsApi(() => token.value)
const loaded = new Set()

async function reload(section) {
  if (section === 'providers') {
    const [backends, keys, types, tools] = await Promise.all([api.backends(), api.keys(), api.types(), api.nativeTools()])
    Object.assign(state, { backends: backends.backends, keys: keys.providers, types: types.backend_types, tools: tools.tools })
  } else if (section === 'models') {
    const [models, options, current] = await Promise.all([api.models(), api.presetOptions(), api.defaultModel()])
    modelCatalog.value = models
    Object.assign(state, {
      models, options: options.presets, currentDefault: current.default_model?.includes('/workbench-')
        ? options.configured_default || current.default_model : current.default_model || '',
      configuredDefault: options.configured_default || '',
    })
  } else {
    state.diagnostics = null
    state.diagnostics = await request('/api/workbench/info')
  }
  loaded.add(section)
}

async function loadModelsPage() {
  await Promise.all([reload('providers'), reload('models')])
  modelTabReady.value = true
}

function clearDefault() {
  return run(async () => {
    await api.setDefault('')
    await reload('models')
    return 'Default model cleared.'
  })
}

async function run(action) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    notice.value = await action() || ''
  } catch (failure) {
    if (failure.auth === 'admin') {
      token.value = ''
      needsAdmin.value = true
      nextTick(() => dialog.value?.querySelector('#global-admin-token')?.focus())
    } else if (failure.name !== 'AbortError') {
      error.value = failure.message
    }
  } finally {
    busy.value = false
  }
}
provide('globalSettings', { api, run, reload, busy })

async function openTab(next) {
  if (busy.value) return
  tab.value = next
  error.value = ''
  notice.value = ''
  if (next === 'Preferences') return
  const section = next.toLowerCase()
  if (section === 'models') {
    if (!modelTabReady.value) await run(loadModelsPage)
  } else if (!loaded.has(section)) {
    await run(() => reload(section))
  }
}

function moveTab(event) {
  if (busy.value || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = tabs.indexOf(tab.value)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (index + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + tabs.length) % tabs.length
  void openTab(tabs[next])
  nextTick(() => dialog.value?.querySelector(`#global-settings-tab-${tabs[next]}`)?.focus())
}

function saveAdminToken() {
  token.value = tokenDraft.value.trim()
  tokenDraft.value = ''
  needsAdmin.value = false
  if (tab.value === 'Models' && !modelTabReady.value) {
    void run(loadModelsPage)
    return
  }
  notice.value = 'Administrator token set for this settings window. Retry the action.'
  nextTick(() => dialog.value?.querySelector(`#global-settings-tab-${tab.value}`)?.focus())
}

onMounted(() => {
  dialog.value.showModal()
  void openTab('Models')
})
onUnmounted(() => { token.value = ''; tokenDraft.value = '' })

function close() {
  dialog.value.close()
  emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="dialog settings-dialog global-settings-dialog" aria-labelledby="global-settings-title" @cancel.prevent="close">
    <div class="dialog-title">
      <h2 id="global-settings-title">Global settings</h2>
      <button type="button" class="icon-button" aria-label="Close" @click="close"><UiIcon name="close" /></button>
    </div>
    <div class="global-settings-layout">
      <div class="global-settings-nav" role="tablist" aria-label="Global settings" @keydown="moveTab">
        <button v-for="item in tabs" :id="`global-settings-tab-${item}`" :key="item" type="button" role="tab"
          :aria-selected="tab === item" :aria-controls="`global-settings-panel-${item}`" :tabindex="tab === item ? 0 : -1"
          :aria-disabled="busy" @click="openTab(item)">
          <UiIcon :name="{ Models: 'layers', Preferences: 'sliders', Diagnostics: 'pulse' }[item]" />{{ item }}
        </button>
      </div>
      <div class="global-settings-content">
        <form v-if="needsAdmin" class="form-stack preview" @submit.prevent="saveAdminToken">
          <label for="global-admin-token">KT administrator token</label>
          <input id="global-admin-token" v-model="tokenDraft" type="password" autocomplete="off" required />
          <div class="global-settings-actions">
            <button type="submit" :disabled="!tokenDraft.trim()">Use token</button>
            <button type="button" @click="needsAdmin = false; tokenDraft = ''">Cancel</button>
          </div>
        </form>
        <p v-if="error" class="error" role="alert">{{ error }}
          <button v-if="tab === 'Models'" type="button" :disabled="busy" @click="run(loadModelsPage)">Reload settings</button>
        </p>
        <p v-if="notice" class="success" role="status">{{ notice }}</p>
        <section v-for="item in tabs" v-show="tab === item" :id="`global-settings-panel-${item}`" :key="item" class="settings-panel"
          role="tabpanel" :aria-labelledby="`global-settings-tab-${item}`" :aria-busy="busy">
          <template v-if="item === 'Models'">
            <p v-if="!modelTabReady && busy" role="status">Loading providers and models…</p>
            <button v-else-if="!modelTabReady && !needsAdmin && !error" type="button" @click="run(loadModelsPage)">Load model settings</button>
            <ModelsPanel v-if="modelTabReady" :backends="state.backends" :types="state.types" :keys="state.keys" :tools="state.tools"
              :models="state.models" :options="state.options" :current-default="state.currentDefault"
              :configured-default="state.configuredDefault" @clear-default="clearDefault" />
          </template>
          <div v-else-if="item === 'Preferences'" class="form-stack">
            <label>Chat text size
              <select v-model.number="preferences.chatTextSize">
                <option v-for="size in [12, 14, 16, 18]" :key="size" :value="size">{{ size }} px</option>
              </select>
            </label>
            <label class="check-field"><input v-model="preferences.collapseTools" type="checkbox" />Collapse tool calls by default</label>
            <label class="check-field"><input v-model="preferences.notifyComplete" type="checkbox" />Notify when a turn finishes</label>
            <label class="check-field"><input v-model="preferences.notifyInput" type="checkbox" />Notify when a Creature needs input</label>
          </div>
          <div v-else class="form-stack">
            <dl class="global-settings-data">
              <dt>Workbench version</dt><dd>{{ workbenchVersion }}</dd>
              <dt>KT connection</dt><dd>{{ busy ? 'Checking…' : state.diagnostics ? 'Connected' : 'Unavailable' }}</dd>
              <dt>KT version</dt><dd>{{ state.diagnostics?.kt_version || 'Unavailable' }}</dd>
              <dt>KT configuration folder</dt><dd>{{ state.diagnostics?.config_dir || 'Unavailable' }}</dd>
              <dt>Session storage folder</dt><dd>{{ state.diagnostics?.session_dir || 'Unavailable' }}</dd>
            </dl>
            <button type="button" :disabled="busy" @click="run(() => reload('diagnostics'))">Check connection</button>
          </div>
        </section>
      </div>
    </div>
  </dialog>
</template>
