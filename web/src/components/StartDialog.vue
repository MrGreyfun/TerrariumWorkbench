<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { request } from '../api/kt.js'
import { baseModelId, defaultModelPath, modelId } from '../api/settings.js'
import PathField from './PathField.vue'

const props = defineProps({
  projects: Array, sessions: Array, projectId: String, graphId: String, mode: String,
})
const emit = defineEmits(['close', 'draft', 'started', 'project'])
const dialog = ref()
const step = ref(props.mode === 'add' ? 'creature' : 'choose')
const projectId = ref(props.projectId || props.projects[0]?.id)
const sourceMode = ref('file')
const configurationPath = ref('')
const templateSource = ref('')
const name = ref('')
const workdir = ref('')
const model = ref('')
const root = ref(false)
const filter = ref('')
const models = ref([])
const automaticModel = ref('')
const defaultWarning = ref('')
const templates = ref([])
const loadingTemplates = ref(true)
const templateError = ref(false)
const review = ref(null)
const saved = ref([])
const sourceSession = ref('')
const copyReview = ref(null)
const directories = ref({})
const busy = ref(false)
const error = ref('')
const project = computed(() => props.projects.find(item => item.id === projectId.value))
const source = computed(() => sourceMode.value === 'file' ? configurationPath.value.trim() : templateSource.value)
const requiresSource = computed(() => step.value === 'file' || sourceMode.value === 'template')
const filtered = computed(() => templates.value.filter(item =>
  `${item.name} ${item.description || ''}`.toLowerCase().includes(filter.value.trim().toLowerCase()),
))
const selectedTemplate = computed(() => templates.value.find(item => (item.ref || item.path) === templateSource.value))
const heading = computed(() => ({
  choose: 'New session', file: 'Load from a file or template',
  creature: 'Add Creature', existing: 'Start from an existing session',
})[step.value])
const sources = computed(() => {
  const live = (props.sessions || []).filter(row => row.is_live)
  const open = (props.sessions || []).filter(row => !row.is_live)
  const known = new Set([...live, ...open].map(row => row.saved_name).filter(Boolean))
  const closed = saved.value.filter(row => !known.has(row.name)).map(row => ({
    id: `saved:${row.name}`, config_name: row.terrarium_name || row.title || row.agents?.[0] || row.name,
    saved_name: row.name, is_live: false,
  }))
  return [...live, ...open, ...closed]
})

onMounted(async () => {
  dialog.value.showModal()
  const [modelResult, creatureResult, recipeResult, defaultResult] = await Promise.allSettled([
    request('/api/catalog/models'), request('/api/catalog/creatures-scan'),
    request('/api/catalog/terrariums-scan'), request(defaultModelPath),
  ])
  models.value = modelResult.value || []
  const defaultName = defaultResult.value?.default_model
  if (defaultName && step.value === 'creature') {
    const base = baseModelId(defaultName)
    const matches = models.value.filter(row => modelId(row) === base || (!base.includes('/') && row.name === base))
    if (matches.length === 1 && matches[0].available !== false) {
      if (!model.value) {
        automaticModel.value = modelId(matches[0]) + defaultName.slice(base.length)
        model.value = source.value ? '' : automaticModel.value
      }
    } else {
      defaultWarning.value = `The default model ${defaultName} is unavailable. Select a model for this Creature.`
    }
  }
  templates.value = [
    ...(creatureResult.value || []).map(item => ({ ...item, kind: 'Creature' })),
    ...(props.mode === 'add' ? [] : (recipeResult.value || []).map(item => ({ ...item, kind: 'Recipe' }))),
  ]
  loadingTemplates.value = false
  templateError.value = creatureResult.status === 'rejected' ||
    (props.mode !== 'add' && recipeResult.status === 'rejected')
})

watch(source, (value, previous) => {
  if (value && !previous && model.value === automaticModel.value) model.value = ''
  if (!value && previous && !model.value) model.value = automaticModel.value
})

watch([projectId, sourceMode, source, workdir], () => {
  review.value = null
  error.value = ''
})

function payload() {
  return {
    project_id: projectId.value, path: source.value.trim(), name: name.value,
    model: model.value, pwd: workdir.value, root: root.value, graph_id: props.graphId,
  }
}

async function openExisting() {
  step.value = 'existing'
  try {
    const rows = []
    for (let offset = 0; ; offset += 200) {
      const page = await request(`/api/sessions?limit=200&offset=${offset}`)
      rows.push(...page.sessions)
      if (page.sessions.length < 200) break
    }
    saved.value = rows
  } catch (failure) { error.value = failure.message }
}

async function copy() {
  const row = sources.value.find(item => item.id === sourceSession.value)
  if (!row || busy.value) return
  error.value = ''
  busy.value = true
  try {
    const body = {
      ...(row.is_live ? { graph_id: row.runtime_id } : { saved_name: row.saved_name }),
      project_id: projectId.value,
    }
    if (!copyReview.value) {
      copyReview.value = await request('/api/workbench/copy-preview', { method: 'POST', body })
      directories.value = Object.fromEntries(copyReview.value.members.map(item => [item.id, item.pwd]))
    } else {
      const result = await request('/api/workbench/copy-setup', {
        method: 'POST', body: { ...body, name: copyReview.value.name, directories: directories.value },
      })
      emit('started', result)
    }
  } catch (failure) { error.value = failure.message }
  finally { busy.value = false }
}

async function submit() {
  if (!projectId.value || busy.value || (requiresSource.value && !source.value)) return
  error.value = ''
  busy.value = true
  const body = payload()
  try {
    if (step.value === 'file' && !review.value) {
      const preview = await request('/api/workbench/preview', { method: 'POST', body })
      if (body.path === source.value && body.pwd === workdir.value) review.value = preview
    } else {
      const result = await request('/api/workbench/sessions', { method: 'POST', body })
      emit('started', result)
    }
  } catch (failure) {
    error.value = failure.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog
    ref="dialog" class="dialog"
    :class="{ 'new-session-dialog': step === 'choose' && projects.length, 'configuration-dialog': ['file', 'creature'].includes(step) && projects.length }"
    @cancel.prevent="emit('close')"
  >
    <div class="dialog-title">
      <h2>{{ heading }}</h2>
      <button class="icon-button" aria-label="Close dialog" @click="emit('close')">×</button>
    </div>
    <p v-if="!projects.length">Add a project folder to start a session.</p>
    <button v-if="!projects.length" class="primary" @click="emit('project')">Add project</button>
    <template v-else>
      <label v-if="!graphId">
        Project
        <select v-model="projectId" :disabled="busy" @change="copyReview = null; error = ''">
          <option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <div v-if="step === 'choose'" class="session-options">
        <button type="button" class="session-option" @click="emit('draft', projectId)">
          <span class="session-option-icon blank-icon" aria-hidden="true">+</span>
          <strong>Start from scratch</strong>
          <span class="session-option-description">Open an empty canvas and add your first Creature.</span>
        </button>
        <button type="button" class="session-option" @click="step = 'file'">
          <span class="session-option-icon file-icon" aria-hidden="true"></span>
          <strong>Load from a file or template</strong>
          <span class="session-option-description">Open a Creature configuration or a Terrarium recipe.</span>
        </button>
        <button type="button" class="session-option" @click="openExisting">
          <span class="session-option-icon copy-icon" aria-hidden="true"></span>
          <strong>Start from an existing session</strong>
          <span class="session-option-description">Choose what to carry over into a new session.</span>
        </button>
      </div>
      <form v-else-if="step === 'existing'" class="form-stack" @submit.prevent="copy">
        <label>Source session
          <select v-model="sourceSession" required @change="copyReview = null">
            <option value="">Choose a session</option>
            <option v-for="item in sources" :key="item.id" :value="item.id">
              {{ item.config_name }} · {{ item.is_live ? 'Running' : 'Stopped' }}
            </option>
          </select>
        </label>
        <div v-if="!copyReview" class="start-options copy-options">
          <button type="submit" :disabled="!sourceSession || busy"><strong>Copy setup only</strong><span>Copy members, settings and connections. Begin with an empty conversation.</span></button>
          <button type="button" disabled><strong>Fork session</strong><span>Available in a future release.</span></button>
        </div>
        <template v-else>
          <label>New session name<input v-model="copyReview.name" required></label>
          <p>Confirm each Creature’s directory in {{ copyReview.project_path }}.</p>
          <div v-for="member in copyReview.members" :key="member.id">
            <PathField
              v-model="directories[member.id]" :label="member.name" :directory="copyReview.project_path"
              :placeholder="copyReview.project_path" :disabled="busy" required
            />
            <small v-if="!member.pwd">Source directory {{ member.source_pwd }}</small>
          </div>
          <div class="dialog-actions"><button type="submit" class="primary" :disabled="busy">Create session</button></div>
        </template>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </form>
      <form v-else class="form-stack configuration-form" @submit.prevent="submit">
        <fieldset class="configuration-source" :disabled="busy">
          <legend>Configuration source</legend>
          <div class="source-modes">
            <label>
              <input v-model="sourceMode" class="visually-hidden" name="configuration-source" type="radio" value="file">
              <span>Configuration file</span>
            </label>
            <label>
              <input v-model="sourceMode" class="visually-hidden" name="configuration-source" type="radio" value="template">
              <span>Installed templates</span>
            </label>
          </div>
          <PathField
            v-if="sourceMode === 'file'" v-model="configurationPath" label="YAML path" kind="file"
            :directory="project?.path" :required="step === 'file'" :optional="step === 'creature'"
            placeholder="Relative or absolute path"
          />
          <div v-else class="template-panel">
            <label>Search installed templates
              <input v-model="filter" type="search" placeholder="Search by name or description" autocomplete="off">
            </label>
            <p v-if="loadingTemplates" role="status">Loading templates…</p>
            <p v-else-if="!filtered.length" role="status">
              {{ templates.length ? 'No matching templates.' : templateError ? 'Could not load installed templates.' : 'No installed templates.' }}
            </p>
            <div v-else class="template-results" role="radiogroup" aria-label="Installed templates">
              <label v-for="item in filtered" :key="item.ref || item.path" class="template-option">
                <input v-model="templateSource" class="visually-hidden" name="installed-template" type="radio" :value="item.ref || item.path">
                <span class="template-option-content">
                  <span class="template-option-copy">
                    <strong>{{ item.name }}</strong>
                    <span v-if="item.description">{{ item.description }}</span>
                  </span>
                  <small>{{ item.kind }}</small>
                  <span class="template-check" aria-hidden="true">✓</span>
                </span>
              </label>
            </div>
            <p v-if="selectedTemplate && !filtered.includes(selectedTemplate)">Selected template: {{ selectedTemplate.name }}</p>
          </div>
        </fieldset>
        <fieldset class="configuration-settings" :disabled="busy">
          <legend>{{ step === 'creature' ? 'Creature settings' : 'Session settings' }}</legend>
          <div class="configuration-overrides">
            <label>Name <span v-if="source">(optional)</span>
              <input v-model="name" :required="!source" placeholder="e.g. Reviewer">
            </label>
            <label>Model
              <select v-model="model" :required="!source">
                <option value="">{{ source ? 'Use model from configuration' : 'Select a model' }}</option>
                <option v-if="automaticModel.includes('@')" :value="automaticModel">{{ automaticModel }}</option>
                <option
                  v-for="entry in models" :key="`${entry.provider}/${entry.name}`" :value="`${entry.provider}/${entry.name}`"
                  :disabled="entry.available === false"
                >{{ entry.name }} · {{ entry.provider }}</option>
              </select>
              <span v-if="defaultWarning && !source">{{ defaultWarning }}</span>
            </label>
          </div>
          <PathField v-model="workdir" label="Working directory" :directory="project?.path" :placeholder="project?.path" />
          <label v-if="review?.kind !== 'recipe'" class="check-field"><input v-model="root" type="checkbox"> Root Creature</label>
        </fieldset>
        <div v-if="review" class="preview">
          <strong>{{ review.name }}</strong>
          <small>{{ review.pwd }}</small>
          <ul>
            <li v-for="member in review.members" :key="member.name">
              {{ member.name }}
              <small v-if="member.listen?.length">Receives from {{ member.listen.join(', ') }}</small>
              <small v-if="member.send?.length">Sends to {{ member.send.join(', ') }}</small>
            </li>
          </ul>
        </div>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" @click="emit('close')">Cancel</button>
          <button class="primary" :disabled="busy || (requiresSource && !source)" type="submit">
            {{ busy ? 'Working…' : step === 'file' && !review ? 'Preview' : graphId ? 'Add Creature' : 'Start session' }}
          </button>
        </div>
      </form>
      <button v-if="['existing', 'file'].includes(step)" class="text-button" :disabled="busy" @click="step = 'choose'; error = ''">← Session options</button>
    </template>
  </dialog>
</template>
