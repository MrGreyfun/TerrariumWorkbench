<script setup>
import { computed, inject, nextTick, ref, watch } from 'vue'
import { baseModelId, isCreaturePresetName, modelId } from '../api/settings.js'
import ProviderSettings from './ProviderSettings.vue'
import UiIcon from './UiIcon.vue'

const props = defineProps({
  backends: Array, keys: Array, types: Array, tools: Array, models: Array, options: Object,
  configuredDefault: String, currentDefault: String,
})
defineEmits(['clear-default'])
const { busy } = inject('globalSettings')
const page = ref('overview')
const selected = ref('')
const initialSection = ref('')
const addMode = ref('catalog')
const search = ref('')
const toolsOpen = ref(false)
const heading = ref(null)
const opener = ref('')
const defaultProviderName = computed(() => props.currentDefault.includes('/') ? props.currentDefault.split('/')[0] : '')

const providers = computed(() => {
  const rows = new Map(props.backends.map(row => [row.name, { ...row, models: [] }]))
  for (const model of props.models) {
    // Creature-specific parameter overrides are stored as content-addressed KT presets.
    if (model.source === 'user' && isCreaturePresetName(model.name)) continue
    if (!rows.has(model.provider)) rows.set(model.provider, { name: model.provider, source: 'missing', models: [] })
    rows.get(model.provider).models.push(model)
  }
  for (const key of props.keys) {
    if (!rows.has(key.provider)) rows.set(key.provider, { name: key.provider, source: 'credential', models: [] })
    rows.get(key.provider).key = key
  }
  for (const row of rows.values()) {
    row.ready = Boolean(row.available || row.has_token || row.key?.has_key || row.credentials === 'none')
    row.saved = row.ready || row.source === 'user' || row.models.some(model => model.source === 'user')
      || Boolean(props.configuredDefault && row.name === defaultProviderName.value)
  }
  return rows
})
const modelProviders = computed(() => [...providers.value.values()].filter(row => row.source !== 'credential'))
const saved = computed(() => modelProviders.value.filter(row => row.saved))
const catalog = computed(() => modelProviders.value.filter(row => !row.saved).sort((a, b) => a.name.localeCompare(b.name)))
const matches = computed(() => catalog.value.filter(row => row.name.toLowerCase().includes(search.value.trim().toLowerCase())))
const toolKeys = computed(() => [...providers.value.values()].filter(row => row.source === 'credential'))
const provider = computed(() => providers.value.get(selected.value))
const defaultInCatalog = computed(() => providers.value.get(defaultProviderName.value)?.models
  .some(row => modelId(row) === baseModelId(props.currentDefault)))
const returnToCatalog = computed(() => page.value === 'provider' && opener.value === 'catalog' && provider.value && !provider.value.saved)
const sourceLabels = { user: 'Custom connection', package: 'Package provider', missing: 'Missing provider', builtin: 'Built-in provider' }

watch(provider, row => {
  if (page.value === 'provider' && !row) back()
})

function focusHeading() {
  nextTick(() => heading.value?.focus())
}

function openAdd() {
  search.value = ''
  addMode.value = catalog.value.length ? 'catalog' : 'custom'
  page.value = 'add'
  focusHeading()
}

function openProvider(row, trigger, section = '') {
  opener.value = trigger
  initialSection.value = section || (row.ready ? 'models' : 'connection')
  selected.value = row.name
  page.value = 'provider'
  focusHeading()
}

function back() {
  let target = opener.value
  if (returnToCatalog.value) target = 'catalog-' + selected.value
  else if (page.value === 'add') target = 'add-provider'
  else if (target === 'catalog') target = 'provider-' + selected.value
  page.value = returnToCatalog.value ? 'add' : 'overview'
  selected.value = ''
  nextTick(() => (document.getElementById(target) || document.getElementById('add-provider'))?.focus())
}

function created(name) {
  openProvider(providers.value.get(name), 'provider-' + name, 'connection')
}
</script>

<template>
  <div class="models-page">
    <template v-if="page === 'overview'">
      <section class="provider-directory" aria-labelledby="providers-heading">
        <div class="provider-directory-heading">
          <h3 id="providers-heading">Providers</h3>
          <div class="global-settings-actions">
            <button v-if="configuredDefault && !defaultInCatalog" type="button" :disabled="busy" @click="$emit('clear-default')">Clear default model</button>
            <button id="add-provider" class="primary provider-add" type="button" :disabled="busy || (!catalog.length && !types.length)" @click="openAdd">
              <UiIcon name="plus" /> Add provider
            </button>
          </div>
        </div>
        <p v-if="!saved.length">Add a provider to connect your first model.</p>
        <div v-else class="provider-list">
          <button v-for="row in saved" :id="'provider-' + row.name" :key="row.name" type="button" class="provider-row"
            :disabled="busy" @click="openProvider(row, 'provider-' + row.name)">
            <span class="provider-mark"><UiIcon name="plug" /></span>
            <span class="provider-identity"><strong>{{ row.name }}</strong>
              <small>{{ sourceLabels[row.source] || 'Provider' }}
                · {{ row.models.length }} {{ row.models.length === 1 ? 'model' : 'models' }}</small>
            </span>
            <span class="provider-status" :class="{ ready: row.ready }">{{ row.ready ? 'Configured' : 'Setup required' }}</span>
            <UiIcon name="chevron" />
          </button>
        </div>
      </section>

      <details v-if="toolKeys.length" class="tool-credentials" :open="toolsOpen" @toggle="toolsOpen = $event.target.open">
        <summary><UiIcon name="lock" />Tool credentials<UiIcon name="chevron" /></summary>
        <div class="provider-list">
          <button v-for="row in toolKeys" :id="'tool-' + row.name" :key="row.name" type="button" class="provider-row" :disabled="busy" @click="openProvider(row, 'tool-' + row.name, 'connection')">
            <strong>{{ row.name }}</strong>
            <span class="provider-status" :class="{ ready: row.ready }">{{ row.ready ? 'Configured' : 'Setup required' }}</span>
            <UiIcon name="chevron" />
          </button>
        </div>
      </details>
    </template>

    <template v-else>
      <div class="provider-page-heading">
        <button type="button" class="provider-back" :disabled="busy" @click="back"><UiIcon name="back" />
          {{ returnToCatalog ? 'Add provider' : 'Models' }}
        </button>
        <h3 ref="heading" tabindex="-1">{{ page === 'add' ? 'Add provider' : selected }}</h3>
      </div>

      <template v-if="page === 'add'">
        <div class="provider-switch" role="group" aria-label="Provider source">
          <button type="button" :aria-pressed="addMode === 'catalog'" :disabled="busy || !catalog.length" @click="addMode = 'catalog'">From catalog</button>
          <button type="button" :aria-pressed="addMode === 'custom'" :disabled="busy || !types.length" @click="addMode = 'custom'">Custom connection</button>
        </div>
        <div v-show="addMode === 'catalog'" class="provider-directory">
          <label class="provider-search"><UiIcon name="search" /><input v-model="search" type="search" aria-label="Search providers" placeholder="Search providers" /></label>
          <div v-if="matches.length" class="provider-list">
            <button v-for="row in matches" :id="'catalog-' + row.name" :key="row.name" class="provider-row" type="button" :disabled="busy" @click="openProvider(row, 'catalog', 'connection')">
              <strong>{{ row.name }}</strong><UiIcon name="chevron" />
            </button>
          </div>
          <p v-else>No matching providers.</p>
        </div>
        <div v-if="types.length" v-show="addMode === 'custom'">
          <ProviderSettings :types="types" :tools="tools" :existing-names="[...providers.keys()]" @saved="created" @cancel="back" />
        </div>
      </template>
      <ProviderSettings v-else-if="provider" :key="provider.name" :provider="provider" :types="types" :tools="tools"
        :options="options" :current-default="currentDefault" :configured-default="configuredDefault" :initial-section="initialSection"
        @removed="back" />
    </template>
  </div>
</template>
