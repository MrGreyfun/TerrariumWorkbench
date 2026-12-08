<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { modelCapabilities, request } from '../api/kt.js'
import { displayedReasoning, modelBase, modelChoices, reasoningControl, withReasoningChoice } from '../stores/modelReasoning.js'
import PathField from './PathField.vue'
import PromptDocument from './PromptDocument.vue'
import SubagentPanel from './SubagentPanel.vue'
import ToolsPanel from './ToolsPanel.vue'

const props = defineProps({ graphId: String, projectPath: String, creature: Object, chatState: Object, retest: Function })
const emit = defineEmits(['close', 'updated', 'restart'])
const TABS = [
  { id: 'general', label: 'General' }, { id: 'prompt', label: 'System prompt' },
  { id: 'tools', label: 'Tools' }, { id: 'subagents', label: 'Sub-agents' },
]
const dialog = ref()
const tab = ref('general')
const current = ref(null)
const sections = ref(null)
const sectionsError = ref('')
const sectionsLoading = ref(true)
const subagents = ref([])
const subagentsError = ref('')
const subagentsLoading = ref(true)
const subagentPanel = ref()
const prompt = ref('')
const root = ref(false)
const model = ref('')
const legacyEffort = ref(null)
const catalog = ref(null)
const catalogError = ref('')
const draftCapabilities = ref(null)
const capabilitiesError = ref('')
const values = ref({})
const tools = ref({})
const workdir = ref('')
const outputPath = ref('')
const error = ref('')
const notice = ref('')
const busy = ref(false)
const route = `/api/workbench/sessions/${encodeURIComponent(props.graphId)}/creatures/${encodeURIComponent(props.creature.creature_id)}`
let capabilitiesRequest
const fields = [
  { key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 'any' },
  { key: 'top_p', label: 'Top-p', min: 0, max: 1, step: 'any' },
  { key: 'top_k', label: 'Top-k', min: 1, step: 1 },
  { key: 'max_output', label: 'Max output tokens', min: 1, step: 1 },
]
const base = computed(() => modelBase(model.value))
const models = computed(() => modelChoices(catalog.value || [], current.value?.model))
const reasoning = computed(() => reasoningControl(catalog.value || [], model.value))
const effort = computed(() => displayedReasoning(model.value, reasoning.value, legacyEffort.value) || legacyEffort.value || '')
const capabilities = computed(() => model.value === current.value?.model ? current.value.capabilities : draftCapabilities.value)
const unavailable = computed(() => [
  ...(catalog.value && !reasoning.value ? ['Reasoning effort'] : []),
  ...fields.filter(field => !capabilities.value?.[field.key]).map(field => field.label),
])
const parameters = computed(() => {
  const supported = capabilities.value || {}
  const selected = Object.fromEntries(fields
    .filter(({ key }) => supported[key] && values.value[key] != null && values.value[key] !== '')
    .map(({ key }) => [key, values.value[key]]))
  if (legacyEffort.value != null && supported.reasoning_effort?.includes(legacyEffort.value)) {
    selected.reasoning_effort = legacyEffort.value
  }
  return selected
})
const changedGeneral = computed(() => Boolean(current.value) && (
  root.value !== current.value.pending_root || model.value !== current.value.model ||
  Object.keys({ ...current.value.parameters, ...parameters.value })
    .some(key => parameters.value[key] !== current.value.parameters[key])
))
const changedPrompt = computed(() => Boolean(current.value) && prompt.value !== current.value.prompt)
const changedTools = computed(() => Boolean(current.value) && current.value.tools.some(tool => tools.value[tool.name] !== tool.enabled))
const changed = computed(() => changedGeneral.value || changedPrompt.value || changedTools.value)
const dirty = computed(() => ({ general: changedGeneral.value, prompt: changedPrompt.value, tools: changedTools.value }))
// Windows paths differ only in separators and case between the project and the Creature.
const plain = value => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const workdirLabel = computed(() => {
  const pwd = current.value?.pwd || ''
  const base = plain(props.projectPath)
  if (!base || plain(pwd) === base) return 'the project root'
  return plain(pwd).startsWith(`${base}/`) ? pwd.slice(base.length + 1) : pwd
})

function populate(data) {
  props.chatState.settings = data
  current.value = data
  model.value = data.model
  legacyEffort.value = data.parameters.reasoning_effort ?? null
  prompt.value = data.prompt
  values.value = { ...data.parameters }
  tools.value = Object.fromEntries(data.tools.map(item => [item.name, item.enabled]))
  root.value = data.pending_root
  workdir.value = data.pwd
}

onMounted(async () => {
  dialog.value.showModal()
  loadCatalog()
  const [settings, promptSections, listed] = await Promise.allSettled([
    request(`${route}/settings`), request(`${route}/system-prompt`), request(`${route}/subagents`),
  ])
  if (settings.status === 'fulfilled') populate(settings.value)
  else error.value = settings.reason.message
  if (promptSections.status === 'fulfilled') {
    sections.value = promptSections.value
    prompt.value = promptSections.value.base
  } else {
    sectionsError.value = promptSections.reason.message
  }
  sectionsLoading.value = false
  if (listed.status === 'fulfilled') {
    subagents.value = listed.value.subagents
  } else {
    subagentsError.value = listed.reason.status === 404
      ? 'Restart the Workbench backend to manage sub-agents.'
      : listed.reason.message
  }
  subagentsLoading.value = false
})

async function loadCatalog() {
  catalogError.value = ''
  try {
    catalog.value = await request('/api/catalog/models')
  } catch (failure) {
    catalogError.value = failure.message
  }
}

async function loadCapabilities() {
  capabilitiesRequest?.abort()
  draftCapabilities.value = null
  capabilitiesError.value = ''
  if (model.value === current.value?.model) return

  const controller = new AbortController()
  capabilitiesRequest = controller
  try {
    const supported = await modelCapabilities(`${route}/settings`, model.value, controller.signal)
    if (!controller.signal.aborted) draftCapabilities.value = supported
  } catch (failure) {
    if (!controller.signal.aborted) capabilitiesError.value = failure.message
  }
}

watch(model, loadCapabilities, { flush: 'sync' })
onUnmounted(() => capabilitiesRequest?.abort())

function selectModel(event) {
  const selected = event.target.value
  if (selected === base.value) return
  const item = models.value.find(choice => choice.value === selected)
  if (item?.backend_type?.startsWith('anthropic') && values.value.temperature != null && values.value.temperature !== '') {
    delete values.value.top_p
  }
  legacyEffort.value = null
  model.value = selected
}

function selectEffort(event) {
  legacyEffort.value = null
  model.value = withReasoningChoice(model.value, reasoning.value, event.target.value)
}

function moveTab(event) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
  if (!step) return
  event.preventDefault()
  const index = TABS.findIndex(item => item.id === tab.value)
  tab.value = TABS[(index + step + TABS.length) % TABS.length].id
  nextTick(() => dialog.value.querySelector(`#settings-tab-${tab.value}`)?.focus())
}

async function action(work, success) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await work()
    notice.value = success
    emit('updated')
  } catch (failure) {
    error.value = failure.message
  } finally { busy.value = false }
}

// The locked parts follow the instructions, so they are read again after every change.
async function loadSections() {
  sectionsLoading.value = true
  try {
    sections.value = await request(`${route}/system-prompt`)
    sectionsError.value = ''
  } catch (failure) {
    sectionsError.value = failure.message
  } finally { sectionsLoading.value = false }
}

function apply() {
  if (!changed.value || !capabilities.value || props.chatState.processing) return
  return action(async () => {
    populate(await request(`${route}/settings`, {
      method: 'PUT', body: { prompt: prompt.value, model: model.value, parameters: parameters.value, tools: tools.value, root: root.value },
    }))
    await loadSections()
  }, 'Settings applied.')
}

// Creating or editing a sub-agent is its own action; the prompt's sub-agent inventory follows it.
function saveSubagent({ body, replacing }) {
  return action(async () => {
    const data = await request(`${route}/subagents${replacing ? `/${encodeURIComponent(replacing)}` : ''}`, {
      method: replacing ? 'PUT' : 'POST', body,
    })
    subagents.value = data.subagents
    subagentPanel.value?.close()
    await loadSections()
  }, replacing ? 'Sub-agent updated.' : 'Sub-agent created.')
}

function setDirectory() {  return action(async () => {
    const data = await request(`${route}/working-directory`, { method: 'PUT', body: { path: workdir.value } })
    current.value.pwd = data.pwd
    workdir.value = data.pwd
  }, 'Working directory updated.')
}

function saveFile() {
  return action(async () => {
    const data = await request(`${route}/export`, { method: 'POST', body: { path: outputPath.value } })
    current.value.saved_path = data.path
  }, 'Creature configuration saved.')
}

// Enter in a path field runs that field's action instead of submitting the whole form.
function enter(event, run) {
  if (event.target.tagName !== 'INPUT') return
  event.preventDefault()
  run()
}

async function repeat() {
  await action(async () => {
    if (!await props.retest(props.chatState.lastInput)) throw new Error(props.chatState.error || 'Could not send the test')
  }, 'Sent the previous input as a new turn in this conversation.')
}
</script>

<template>
  <dialog ref="dialog" class="dialog settings-dialog" @cancel.prevent="emit('close')">
    <div class="dialog-title"><h2>{{ creature.name }} settings</h2><button class="icon-button" aria-label="Close" @click="emit('close')">×</button></div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="success" role="status">{{ notice }}</p>
    <p v-if="!current && !error" role="status">Loading settings…</p>
    <form v-if="current" class="settings-form" @submit.prevent="apply">
      <div class="settings-tabs" role="tablist" aria-label="Creature settings" @keydown="moveTab">
        <button
          v-for="item in TABS" :id="`settings-tab-${item.id}`" :key="item.id" type="button" role="tab"
          :aria-selected="tab === item.id" :aria-controls="`settings-panel-${item.id}`" :tabindex="tab === item.id ? 0 : -1"
          @click="tab = item.id"
        >{{ item.label }}<i v-if="dirty[item.id]" aria-label="Unsaved changes"></i></button>
      </div>
      <section
        v-if="tab === 'general'" id="settings-panel-general" class="settings-panel" role="tabpanel"
        aria-labelledby="settings-tab-general"
      >
        <div class="settings-type">
          <label>Creature type
            <select v-model="root"><option :value="false">Ordinary</option><option :value="true">Root</option></select>
          </label>
          <small>Current type is {{ current.root ? 'Root' : 'Ordinary' }}.</small>
          <p v-if="root !== current.root">The role and permissions take effect after restart in a new session.</p>
          <button v-if="current.pending_root !== current.root && root === current.pending_root" type="button" @click="emit('restart')">Start a new session with these settings</button>
        </div>
        <div class="settings-grid">
          <label>Model
            <select :value="base" :disabled="busy || !catalog" @change="selectModel">
              <option v-if="!base" value="" disabled>Select a model</option>
              <option v-for="item in models" :key="item.value" :value="item.value" :disabled="item.available === false">
                {{ item.provider ? `${item.name} (${item.provider})` : item.name }}
              </option>
            </select>
          </label>
          <label v-if="reasoning">Reasoning effort
            <select :value="effort" :disabled="busy" @change="selectEffort">
              <option v-if="!effort" value="" disabled>Model default</option>
              <option v-else-if="!reasoning.options.includes(effort)" :value="effort" disabled>{{ effort }}</option>
              <option v-for="option in reasoning.options" :key="option" :value="option">{{ option }}</option>
            </select>
          </label>
        </div>
        <div v-if="catalogError" class="settings-load-error">
          <p class="error" role="alert">{{ catalogError }}</p>
          <button type="button" @click="loadCatalog">Retry models</button>
        </div>
        <p v-else-if="!catalog" role="status">Loading models…</p>
        <template v-if="capabilities">
          <div v-if="fields.some(field => capabilities[field.key])" class="settings-grid">
            <template v-for="field in fields" :key="field.key">
              <label v-if="capabilities[field.key]">{{ field.label }}
                <input v-model.number="values[field.key]" type="number" :min="field.min" :max="field.max" :step="field.step" placeholder="Inherited">
              </label>
            </template>
          </div>
          <div v-if="unavailable.length" class="settings-unavailable">
            <strong>Unavailable for this model</strong>
            <span>{{ unavailable.join(' · ') }}</span>
          </div>
        </template>
        <div v-else-if="capabilitiesError" class="settings-load-error">
          <p class="error" role="alert">{{ capabilitiesError }}</p>
          <button type="button" @click="loadCapabilities">Retry parameters</button>
        </div>
        <p v-else role="status">Loading model parameters…</p>
        <div class="settings-block" @keydown.enter="enter($event, setDirectory)">
          <PathField v-model="workdir" label="Working directory" :directory="projectPath || current.pwd" :disabled="busy" />
          <div class="settings-block-foot">
            <small :title="current.pwd">Now in {{ workdirLabel }}</small>
            <button type="button" :disabled="busy || workdir === current.pwd" @click="setDirectory">Change directory</button>
          </div>
        </div>
        <div class="settings-block" @keydown.enter="enter($event, saveFile)">
          <PathField
            v-model="outputPath" label="Save as Creature configuration" kind="save" :directory="projectPath || current.pwd"
            placeholder="reviewer.yaml" suggested-name="reviewer.yaml" :disabled="busy"
          />
          <div class="settings-block-foot">
            <small v-if="current.saved_path">Saved to {{ current.saved_path }}</small>
            <button type="button" :disabled="busy || changed" @click="saveFile">Save configuration</button>
          </div>
        </div>
      </section>
      <section
        v-else-if="tab === 'prompt'" id="settings-panel-prompt" class="settings-panel" role="tabpanel"
        aria-labelledby="settings-tab-prompt"
      >
        <PromptDocument v-model="prompt" :sections="sections" :loading="sectionsLoading" :error="sectionsError" />
      </section>
      <section
        v-else-if="tab === 'tools'" id="settings-panel-tools" class="settings-panel" role="tabpanel"
        aria-labelledby="settings-tab-tools"
      >
        <ToolsPanel v-model="tools" :tools="current.tools" />
      </section>
      <section
        v-else-if="tab === 'subagents'" id="settings-panel-subagents" class="settings-panel" role="tabpanel"
        aria-labelledby="settings-tab-subagents"
      >
        <p v-if="subagentsError" class="error" role="alert">{{ subagentsError }}</p>
        <p v-else-if="subagentsLoading" role="status">Loading sub-agents…</p>
        <SubagentPanel
          v-else ref="subagentPanel" :subagents="subagents" :tools="current.tools" :busy="busy"
          :disabled="chatState.processing" @save="saveSubagent"
        />
      </section>
      <div class="dialog-actions settings-footer">
        <p v-if="chatState.processing" class="settings-hint" role="status">Available when the turn finishes.</p>
        <button type="button" :disabled="busy || changed || !chatState.lastInput" title="Send the last input again in this conversation" @click="repeat">Retest last input</button>
        <button type="submit" class="primary" :disabled="busy || !changed || !capabilities || chatState.processing">Apply to Creature</button>
      </div>
    </form>
  </dialog>
</template>
