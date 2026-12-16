<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import SpeedButton from './SpeedButton.vue'
import UiIcon from './UiIcon.vue'
import { request, saveModelSettings } from '../api/kt.js'
import { useAnchoredPopover } from '../composables/useAnchoredPopover.js'
import { modelCatalog as catalog } from '../stores/modelCatalog.js'
import {
  displayedReasoning, effortLabel, findPreset, modelBase, modelChoices, reasoningControl,
  selectedReasoning, speedControl, variationChoices, withReasoningChoice, withSpeed,
} from '../stores/modelReasoning.js'

const props = defineProps({ graphId: String, creature: Object, chat: Object })
const { anchor, panel, panelId, onToggle } = useAnchoredPopover({ width: 276, maxHeight: 328 })
const modelButton = ref()
const activeRow = ref()
const choosingModel = ref(false)
const open = ref(false)
const loading = ref(false)
const saving = ref(false)
const savingSettings = ref(null)
const error = ref('')
const draftIndex = ref(null)
const effortTrack = ref()
const effortThumb = ref()
const hoverThumb = ref(false)
const hoveredTick = ref(null)
let loadRevision = 0
let effortPointer = null

const route = computed(() => `/api/workbench/sessions/${encodeURIComponent(props.graphId)}/creatures/${encodeURIComponent(props.creature.creature_id)}/settings`)
const settings = computed(() => props.chat.settings || savingSettings.value)
const base = computed(() => modelBase(settings.value?.model))
const label = computed(() => base.value.split('/').at(-1) || props.chat.model.model || props.creature.model || 'Model')
const control = computed(() => reasoningControl(catalog.value, settings.value?.model))
const options = computed(() => control.value?.options || [])
const speed = computed(() => {
  const selector = settings.value?.model
  const preset = findPreset(catalog.value, selector)
  return speedControl(preset, variationChoices(selector, preset).speed)
})
const fast = computed(() => speed.value?.fast ?? (!catalog.value.length && Boolean(settings.value?.fast_mode)))
const hasControls = computed(() => options.value.length || speed.value)

// Restore the collapsed badge on reconnect, even before the first popover opens.
watch(() => [route.value, props.chat.model.llm_name, props.chat.settings], async (_, __, cleanup) => {
  if (settings.value || !props.chat.model.llm_name) return
  let active = true
  cleanup(() => { active = false })
  try {
    const config = await request(route.value)
    if (active && !settings.value) props.chat.settings = config
  } catch { /* Opening the panel retries and surfaces errors. */ }
}, { immediate: true })
const legacyEffort = computed(() => settings.value?.parameters?.reasoning_effort)
const appliedChoice = computed(() => selectedReasoning(settings.value?.model, control.value, legacyEffort.value))
const displayedEffort = computed(() => displayedReasoning(settings.value?.model, control.value, legacyEffort.value))
const appliedIndex = computed(() => Math.max(0, options.value.indexOf(displayedEffort.value)))
const index = computed(() => draftIndex.value ?? appliedIndex.value)
const selectedEffort = computed(() => effortLabel(draftIndex.value == null ? displayedEffort.value || legacyEffort.value : options.value[index.value]))
const effortFraction = computed(() => index.value / Math.max(1, options.value.length - 1))
const hasSelection = computed(() => draftIndex.value != null || Boolean(displayedEffort.value))
const disabled = computed(() => loading.value || saving.value || props.chat.processing)
const models = computed(() => modelChoices(catalog.value, settings.value?.model, label.value))

async function toggle(event) {
  onToggle(event)
  open.value = event.newState === 'open'
  const revision = ++loadRevision
  clearEffortPointer()
  if (!open.value) return
  choosingModel.value = false
  draftIndex.value = null
  error.value = ''
  loading.value = true
  const [config, models] = await Promise.allSettled([request(route.value), request('/api/catalog/models')])
  if (revision !== loadRevision) return
  if (config.status === 'fulfilled') props.chat.settings = config.value
  else error.value = config.reason.message
  if (models.status === 'fulfilled') catalog.value = models.value
  else if (!error.value) error.value = models.reason.message
  loading.value = false
  if (settings.value && !hasControls.value) await chooseModel()
}

async function chooseModel() {
  choosingModel.value = true
  await nextTick()
  const row = activeRow.value || panel.value?.querySelector('.model-choice:not(:disabled)')
  row?.focus()
  row?.scrollIntoView({ block: 'nearest' })
}

async function showEffort() {
  choosingModel.value = false
  await nextTick()
  modelButton.value?.focus()
}

async function apply(body) {
  if (disabled.value) return false
  savingSettings.value = settings.value
  saving.value = true
  error.value = ''
  try {
    props.chat.settings = await saveModelSettings(route.value, body)
    return true
  } catch (failure) {
    error.value = failure.message
    return false
  } finally {
    saving.value = false
    draftIndex.value = null
    savingSettings.value = null
  }
}

async function selectModel(model) {
  if (model !== base.value && !(await apply({ model, reasoning_effort: null }))) return
  if (hasControls.value) await showEffort()
  else await chooseModel()
}

function previewEffort(event) {
  if (disabled.value) event.target.value = index.value
  else draftIndex.value = Number(event.target.value)
}

async function selectEffort(event) {
  if (disabled.value) {
    event.target.value = index.value
    return
  }
  await saveEffortAt(Number(event.target.value))
  event.target.value = appliedIndex.value
}

async function saveEffortAt(next) {
  if (disabled.value) return
  const choice = options.value[next]
  if (!choice || displayedEffort.value === choice) {
    draftIndex.value = null
    return
  }
  draftIndex.value = next
  await saveEffort(choice)
}

async function saveEffort(choice) {
  const model = withReasoningChoice(settings.value.model, control.value, choice)
  await apply({ model, reasoning_effort: null })
}

function updateEffortHover() {
  const track = effortTrack.value?.getBoundingClientRect()
  const thumb = effortThumb.value?.getBoundingClientRect()
  if (!effortPointer || !track?.width || !thumb) {
    hoverThumb.value = false
    hoveredTick.value = null
    return
  }
  const { x, y } = effortPointer
  const radius = thumb.width / 2
  hoverThumb.value = hasSelection.value && Math.hypot(x - thumb.left - radius, y - thumb.top - radius) <= radius
  const spacing = track.width / (options.value.length - 1)
  const tick = Math.round((x - track.left) / spacing)
  const nearTick = tick >= 0 && tick < options.value.length && Math.hypot(x - track.left - tick * spacing, y - track.top - track.height / 2) <= 9
  hoveredTick.value = !hoverThumb.value && nearTick ? tick : null
}

function moveEffortPointer(event) {
  effortPointer = { x: event.clientX, y: event.clientY }
  updateEffortHover()
}

function clearEffortPointer() {
  effortPointer = null
  updateEffortHover()
}
</script>

<template>
  <button ref="anchor" type="button" class="quick-model-button" aria-haspopup="dialog" :aria-expanded="open" :popovertarget="panelId" :title="[label, displayedEffort && effortLabel(displayedEffort)].filter(Boolean).join(' · ')">
    <UiIcon v-if="fast" name="bolt" class="fast-badge" />
    <span class="model-label">{{ label }}</span><small v-if="displayedEffort">{{ effortLabel(displayedEffort) }}</small><span class="composer-chevron" aria-hidden="true" />
  </button>
  <section :id="panelId" ref="panel" popover="auto" role="dialog" aria-label="Model settings" class="quick-model-panel" @toggle="toggle">
    <div v-if="loading" class="model-panel-message" role="status">Loading model settings…</div>
    <template v-else-if="choosingModel">
      <header class="model-list-header">
        <button v-if="hasControls" type="button" class="model-back" aria-label="Back to model controls" @click="showEffort">‹</button>
        <span>Choose model</span>
      </header>
      <div class="model-choices">
        <button v-for="item in models" :ref="item.value === base ? el => { activeRow = el } : undefined" :key="item.value" type="button" class="model-choice" :aria-pressed="item.value === base" :disabled="disabled || item.available === false" @click="selectModel(item.value)">
          <span class="model-choice-name">{{ item.name }}<small v-if="item.provider">{{ item.provider }}</small></span><span v-if="item.value === base" aria-label="Current model" class="model-check">✓</span>
        </button>
        <p v-if="!models.length" class="model-panel-message">No models available</p>
      </div>
    </template>
    <div v-else class="effort-panel">
      <SpeedButton v-if="speed" compact :fast="fast" :disabled="disabled" @click="apply({ model: withSpeed(settings.model, speed.next) })" />
      <p v-if="options.length" class="effort-heading">{{ selectedEffort }}</p>
      <button ref="modelButton" type="button" class="model-list-trigger" :disabled="saving || !settings" :aria-label="`Choose model, current model ${label}`" @click="chooseModel">{{ label }}<span class="composer-chevron" aria-hidden="true" /></button>
      <div v-if="options.length > 1" class="effort-control" :class="{ 'effort-default': !hasSelection }" :style="{ '--effort-progress': effortFraction }" @pointermove="moveEffortPointer" @pointerleave="clearEffortPointer" @pointercancel="clearEffortPointer">
        <div class="effort-rail" aria-hidden="true"><span class="effort-fill" /></div>
        <div ref="effortTrack" class="effort-positions" aria-hidden="true">
          <div class="effort-ticks"><span v-for="(choice, tick) in options" :key="choice" class="effort-tick" :class="{ hovered: hoveredTick === tick }" /></div>
          <div class="effort-position" @transitionend.self="updateEffortHover">
            <span ref="effortThumb" class="effort-thumb" :class="{ hovered: hoverThumb }" />
          </div>
        </div>
        <input type="range" min="0" :max="options.length - 1" step="1" :value="index" aria-label="Reasoning effort" :aria-valuetext="selectedEffort" :aria-disabled="disabled" :disabled="chat.processing" @input="previewEffort" @change="selectEffort" @click="!hasSelection && selectEffort($event)" @keydown.enter.prevent="selectEffort" />
      </div>
      <button v-else-if="options.length === 1" type="button" class="text-button" :disabled="disabled || displayedEffort === options[0]" @click="saveEffortAt(0)">{{ effortLabel(options[0]) }}</button>
      <button v-if="options.length" type="button" class="text-button model-default" :disabled="disabled || !(appliedChoice || legacyEffort)" @click="saveEffort('')">Use model default</button>
    </div>
    <p v-if="chat.processing" class="model-panel-message" role="status">Available when the turn finishes.</p>
    <p v-if="error" class="model-panel-message error" role="alert">{{ error }}</p>
  </section>
</template>
