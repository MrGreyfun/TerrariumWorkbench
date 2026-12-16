<script setup>
import { computed, inject, ref, watch } from 'vue'
import ModelPresetForm from './ModelPresetForm.vue'
import UiIcon from './UiIcon.vue'
import SpeedButton from './SpeedButton.vue'
import { speedControl, variationChoices } from '../stores/modelReasoning.js'
import { baseModelId, modelId } from '../api/settings.js'

const props = defineProps({ provider: Object, types: Array, models: Array, options: Object, currentDefault: String, configuredDefault: String })
const { api, run, reload, busy } = inject('globalSettings')
const selected = ref('')
const filter = ref('')
const discovered = ref(null)
const discoveredAt = ref('')
const editor = ref(null)
const confirming = ref('')
const variations = ref({})
const search = ref('')
const advancedFields = [
  ['extra_body', 'Extra request body', {}],
  ['retry_policy', 'Retry policy (null uses provider defaults)', null],
  ['provider_native_tools', 'Native tool override (null inherits)', null],
  ['context_aliases', 'Context aliases', {}],
  ['variation_groups', 'Parameter variations', {}],
]
const rows = computed(() => props.models.filter(row =>
  `${modelId(row)} ${row.model}`.toLowerCase().includes(filter.value.toLowerCase()),
))
const current = computed(() => props.models.find(row => modelId(row) === selected.value))
const boundToCreature = computed(() => Boolean(current.value?.exclusive_to
  || props.types.find(type => type.name === current.value?.backend_type)?.creature_class))
const canDiscover = computed(() => props.provider.model_discovery || props.provider.name === 'google-antigravity')
const testSelector = computed(() => {
  const options = Object.entries(variations.value).filter(([, value]) => value).map(([group, value]) => `${group}=${value}`)
  return selected.value + (options.length ? '@' + options.join(',') : '')
})
const discoveryRows = computed(() => (discovered.value || []).flatMap(row =>
  row.preset_choices?.length
    ? row.preset_choices.map(name => ({ ...row, preset: { ...row.preset, name } }))
    : [row],
).filter(row => `${row.id} ${row.name || ''} ${row.preset?.name || ''}`.toLowerCase().includes(search.value.toLowerCase())))

const speed = computed(() => speedControl(current.value, variations.value.speed))
watch([selected, () => props.currentDefault], () => {
  variations.value = selected.value === baseModelId(props.currentDefault) ? variationChoices(props.currentDefault, current.value) : {}
  confirming.value = ''
})

function openEditor(row = {}, mode = 'new', discoveredId = '') {
  if (mode === 'new' || mode === 'discover') selected.value = ''
  const metadata = row.provider && row.name ? props.options[modelId(row)] : {}
  const details = mode === 'discover' ? row : { ...row, ...metadata }
  editor.value = {
    mode, discoveredId,
    name: mode === 'copy' ? `${row.name}-copy` : row.name || '',
    model: row.model || '',
    max_context: row.max_context ?? 128000,
    max_output: row.max_output ?? 16384,
    context_window: row.context_window ?? '',
    temperature: row.temperature ?? '',
    reasoning_effort: row.reasoning_effort || '',
    service_tier: row.service_tier || '',
    advanced: Object.fromEntries(advancedFields.map(([field, , fallback]) => [
      field, JSON.stringify(details[field] ?? fallback, null, 2),
    ])),
  }
  confirming.value = ''
}

function importModel(row) {
  const existing = row.preset?.name
  const matching = props.models.find(model => model.name === existing)
  if (row.has_preset && matching) {
    editor.value = null
    filter.value = ''
    selected.value = modelId(matching)
    return
  }
  const draft = row.preset || { name: row.id.replaceAll(/[/@]/g, '-'), model: row.id }
  openEditor({ ...draft, provider: props.provider.name }, 'discover', row.createNamedPreset ? '' : row.id)
}

function select(row) {
  editor.value = null
  selected.value = selected.value === modelId(row) ? '' : modelId(row)
}

function save() {
  return run(async () => {
    const { advanced, mode, discoveredId, ...draft } = editor.value
    const payload = {
      ...draft, provider: props.provider.name, name: draft.name.trim(), model: draft.model.trim(),
      temperature: draft.temperature === '' ? null : draft.temperature,
      context_window: draft.context_window === '' ? null : draft.context_window,
      create_only: ['new', 'copy', 'discover'].includes(mode),
    }
    if (!payload.name || !payload.model) throw new Error('Enter a preset name and model ID.')
    if (discoveredId) payload.catalog_model_id = discoveredId
    for (const [field, label] of advancedFields) {
      let parsed
      try { parsed = JSON.parse(advanced[field]) } catch { throw new Error(`${label} must be valid JSON.`) }
      const isObject = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      const valid = field === 'provider_native_tools'
        ? parsed === null || (Array.isArray(parsed) && parsed.every(item => typeof item === 'string'))
        : isObject || (field === 'retry_policy' && parsed === null)
      if (!valid) throw new Error(`Check the JSON value for ${label}.`)
      payload[field] = parsed
    }
    await api.saveProfile(payload)
    editor.value = null
    filter.value = ''
    selected.value = modelId(payload)
    await reload('models')
    return 'Model preset saved.'
  })
}

function discover(refresh = false) {
  return run(async () => {
    const result = await api.discover(props.provider.name, refresh, props.models)
    discovered.value = result.models || []
    discoveredAt.value = result.fetched_at || ''
  })
}

function setDefault(name) {
  return run(async () => {
    await api.setDefault(name)
    await reload('models')
    return name ? 'Default model saved.' : 'Default model cleared.'
  })
}

function remove() {
  return run(async () => {
    await api.removeProfile(current.value.provider, current.value.name)
    selected.value = ''
    confirming.value = ''
    await reload('models')
    return 'Model preset removed.'
  })
}

function testModel() {
  return run(async () => {
    const result = await api.testModel(testSelector.value)
    confirming.value = ''
    return `Model responded in ${result.elapsed_ms} ms.`
  })
}
</script>

<template>
  <section class="form-stack provider-models" aria-label="Model catalog">
    <div class="global-settings-banner">
      <h4>Model catalog</h4>
      <div class="global-settings-actions">
        <button v-if="canDiscover && !discovered" type="button" :disabled="busy" title="Browse this provider’s models to open or create a preset" @click="discover()">Discover models</button>
        <button v-if="provider.source !== 'missing'" class="primary provider-add" type="button" :disabled="busy" @click="openEditor()"><UiIcon name="plus" />Add model</button>
      </div>
    </div>
    <section v-if="discovered" class="form-stack global-settings-discovery">
      <div class="global-settings-banner">
        <strong>Discovered models</strong>
        <div class="global-settings-actions">
          <button type="button" :disabled="busy" @click="discover(true)">Refresh</button>
          <button type="button" :disabled="busy" @click="discovered = null">Close</button>
        </div>
      </div>
      <p v-if="discoveredAt">Fetched {{ new Date(discoveredAt).toLocaleString() }}</p>
      <label class="provider-search"><UiIcon name="search" /><input v-model="search" type="search" aria-label="Find discovered models" placeholder="Find discovered models" /></label>
      <p v-if="!discoveryRows.length">No matching models. You can add a model by ID.</p>
      <div class="global-settings-results">
        <button v-for="row in discoveryRows" :key="`${row.id}:${row.preset?.name || ''}`" type="button" :disabled="busy" @click="importModel(row)">
          <span>{{ row.id }}</span><small v-if="row.has_preset">{{ row.preset?.name === row.id ? 'Existing preset' : row.preset?.name }}</small>
        </button>
      </div>
    </section>

    <ModelPresetForm v-if="editor && !selected" :editor="editor" :advanced-fields="advancedFields" :busy="busy"
      @save="save" @cancel="editor = null" />
    <label v-if="models.length > 5" class="provider-search"><UiIcon name="search" /><input v-model="filter" type="search" aria-label="Find presets" placeholder="Find presets" /></label>
    <p v-if="!models.length" class="provider-empty-models">No model presets yet.</p>
    <p v-else-if="!rows.length" class="provider-empty-models">No matching presets.</p>
    <div v-if="rows.length" class="provider-model-list">
      <div v-for="row in rows" :key="modelId(row)">
        <button class="provider-model-toggle" type="button" :disabled="busy" :aria-expanded="selected === modelId(row)" @click="select(row)">
          <span class="provider-model-name"><strong>{{ row.name }}</strong><small v-if="row.model !== row.name">{{ row.model }}</small></span>
          <small v-if="baseModelId(currentDefault) === modelId(row)" class="model-default-tag">Default</small>
          <small v-else-if="row.available === false">Unavailable</small>
          <UiIcon name="chevron" />
        </button>
        <ModelPresetForm v-if="editor && selected === modelId(row)" :editor="editor" :advanced-fields="advancedFields" :busy="busy"
          @save="save" @cancel="editor = null" />
        <section v-else-if="selected === modelId(row)" class="form-stack provider-model-detail">
          <p>{{ current.source === 'user' ? (options[selected]?.has_shipped_preset ? 'User override' : 'User preset') : 'Shipped preset' }} · {{ modelId(current) }}</p>
          <p v-if="boundToCreature">This model runs through its package’s Creature and cannot use the standalone model test.</p>
          <p v-else-if="current.available === false">Configure this provider before using the model.</p>
          <div v-if="Object.keys(current.variation_groups || {}).length" class="global-settings-fields">
            <template v-for="(choices, group) in current.variation_groups" :key="group">
              <label v-if="group === 'speed' && speed">Speed
                <SpeedButton :fast="speed.fast" :disabled="busy" @click="variations.speed = speed.next" />
              </label>
              <label v-else>
                {{ group === 'reasoning' ? 'Reasoning effort' : group }}
                <select :value="variations[group] || ''" :disabled="busy" @change="variations[group] = $event.target.value">
                  <option value="">Preset default</option>
                  <option v-for="(_, option) in choices" :key="option" :value="option">{{ option }}</option>
                </select>
              </label>
            </template>
          </div>
          <div class="global-settings-actions">
            <button type="button" :disabled="busy || current.available === false || (!!configuredDefault && testSelector === currentDefault)" @click="setDefault(testSelector)">Set as default</button>
            <button v-if="configuredDefault && baseModelId(currentDefault) === selected" type="button" :disabled="busy" @click="setDefault('')">Clear default</button>
            <button type="button" :disabled="busy || provider.source === 'missing'" @click="openEditor(current, current.source === 'user' ? 'edit' : 'override')">{{ current.source === 'user' ? 'Edit preset' : 'Customize preset' }}</button>
            <button type="button" :disabled="busy || provider.source === 'missing'" @click="openEditor(current, 'copy')">Duplicate</button>
            <button type="button" :disabled="busy || current.available === false || boundToCreature"
              @click="confirming = 'test'">Test model</button>
            <button v-if="current.source === 'user'" type="button" :disabled="busy" @click="confirming = 'remove'">Remove preset</button>
          </div>
          <div v-if="confirming" class="preview">
            <p v-if="confirming === 'test'">Send one short request to {{ testSelector }}? It may consume provider quota.</p>
            <p v-else>Remove {{ selected }}?<template v-if="options[selected]?.has_shipped_preset"> The shipped preset will be restored.</template></p>
            <div class="global-settings-actions">
              <button v-if="confirming === 'test'" type="button" :disabled="busy" @click="testModel">Send test request</button>
              <button v-else type="button" :disabled="busy" @click="remove">Remove</button>
              <button type="button" :disabled="busy" @click="confirming = ''">Cancel</button>
            </div>
          </div>
        </section>
      </div>
    </div>
  </section>
</template>
