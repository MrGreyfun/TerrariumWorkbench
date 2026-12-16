<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { presetEffort } from '../stores/presetEffort.js'
import TokenLimit from './TokenLimit.vue'

const props = defineProps({ editor: Object, advancedFields: Array, busy: Boolean })
const mapping = ref({})
const effort = computed(() => presetEffort(props.editor, mapping.value))
const adding = ref(false)
const entry = ref(null)
const duplicate = ref('')
const notice = ref('')
const invalid = ref(false)

async function startAdding() {
  notice.value = ''
  duplicate.value = ''
  adding.value = true
  await nextTick()
  entry.value?.focus()
}

function cancelAdding() {
  adding.value = false
  invalid.value = false
}

function finishAdding() {
  if (!adding.value || !entry.value) return true
  const key = entry.value.value.trim()
  if (effort.value.options.includes(key)) duplicate.value = key
  else if (key && !effort.value.update(key, true)) {
    invalid.value = true
    return false
  }
  cancelAdding()
  return true
}

function onKey(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter') {
    event.preventDefault()
    finishAdding()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelAdding()
  }
}

function removeEffort(key) {
  const control = effort.value
  if (!control.update(key, false)) return
  mapping.value = { path: control.path, group: control.group }
  notice.value = key === control.current ? 'Default reset to provider default.' : ''
}
const emit = defineEmits(['save', 'cancel'])
const limits = ref([])
function submit() {
  if (!finishAdding()) return entry.value?.focus()
  if (limits.value.map(field => field.normalize()).every(Boolean)) emit('save')
}
const form = ref(null)
onMounted(() => form.value.querySelector('input:not([readonly])')?.focus())
</script>

<template>
  <form ref="form" class="form-stack provider-model-detail" @submit.prevent="submit">
    <h4>{{ ['edit', 'override'].includes(editor.mode) ? 'Edit model preset' : 'Add model preset' }}</h4>
    <label>Preset name<input v-model="editor.name" :readonly="['edit', 'override'].includes(editor.mode)" required /></label>
    <label>Model ID<input v-model="editor.model" :readonly="editor.mode === 'discover'" required spellcheck="false" /></label>
    <div class="global-settings-fields">
      <TokenLimit v-for="(label, key) in { max_context: 'Maximum context', max_output: 'Maximum output', context_window: 'Context window' }"
        :key="key" ref="limits" v-model="editor[key]" :required="key !== 'context_window'">{{ label }}</TokenLimit>
      <label>Temperature<input v-model.number="editor.temperature" type="number" step="any" /></label>
    </div>
    <section class="form-stack preset-effort">
      <h4>Model capabilities</h4>
      <div role="group" aria-label="Supported reasoning efforts">
        <div class="capability-label">Supported reasoning efforts</div>
        <div class="effort-tags">
          <span v-for="key in effort.options" :key="key" class="effort-tag" :class="{ duplicate: duplicate === key }">
            {{ key }}
            <button v-if="effort.editable" type="button" :aria-label="'Remove ' + key" @click="removeEffort(key)">×</button>
          </span>
          <template v-if="effort.editable">
            <input v-if="adding" ref="entry" aria-label="New effort" placeholder="Effort" spellcheck="false"
              :aria-invalid="invalid" @input="invalid = false" @keydown="onKey" @blur="finishAdding" />
            <button v-else type="button" @click="startAdding">+ Add</button>
          </template>
        </div>
        <small v-if="invalid" class="error" role="alert">Effort names cannot contain @, commas or equals signs.</small>
        <small v-else-if="notice" role="status">{{ notice }}</small>
      </div>
      <label v-if="effort.editable">Default reasoning effort
        <select :value="effort.current" @change="effort.select($event.target.value); notice = ''">
          <option value="">Provider default</option>
          <option v-if="effort.current && !effort.options.includes(effort.current)" :value="effort.current">{{ effort.current }}</option>
          <option v-for="key in effort.options" :key="key" :value="key">{{ key }}</option>
        </select>
      </label>
      <small v-else>Edit custom mappings in Advanced model settings.</small>
    </section>
    <details class="global-settings-advanced">
      <summary>Advanced model settings</summary>
      <label v-if="!effort.editable || effort.path !== 'reasoning_effort'">Top-level reasoning effort<input v-model="editor.reasoning_effort" placeholder="Provider default" /></label>
      <label>Service tier<input v-model="editor.service_tier" placeholder="Provider default" /></label>
      <label v-for="[field, label] in advancedFields" :key="field">{{ label }}
        <textarea v-model="editor.advanced[field]" rows="4" spellcheck="false" />
      </label>
    </details>
    <div class="global-settings-actions">
      <button type="submit" class="primary" :disabled="busy">Save preset</button>
      <button type="button" :disabled="busy" @click="$emit('cancel')">Cancel</button>
    </div>
  </form>
</template>

<style scoped>
.preset-effort { border-top: 1px solid var(--line); padding-top: 12px; }
.capability-label { font-size: 13px; font-weight: 600; }
.effort-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; }
.effort-tags > * {
  display: inline-flex; align-items: center; gap: 3px; min-height: 27px; max-width: 100%; padding: 3px 10px;
  border: 1px solid var(--line); border-radius: 999px; background: var(--paper); font-size: 12px;
}
.effort-tag button { padding: 0; margin-right: -5px; width: 18px; height: 18px; border: 0; border-radius: 50%; color: var(--muted); line-height: 1; }
.effort-tag button:hover { background: var(--panel-hover); color: var(--ink); }
.effort-tags input { width: 92px; color: var(--ink); }
.effort-tags input:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
.effort-tag.duplicate { animation: highlight-option .9s ease-out; }
@keyframes highlight-option { from { background: var(--accent-soft); border-color: var(--accent); } }
</style>
