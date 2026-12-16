<script setup>
import { computed, onMounted, ref, useId } from 'vue'
import { presetEffort } from '../stores/presetEffort.js'
import { effortLabel } from '../stores/modelReasoning.js'
import TokenLimit from './TokenLimit.vue'

const props = defineProps({ editor: Object, advancedFields: Array, busy: Boolean })
const listId = useId()
const mapping = ref({})
const effort = computed(() => presetEffort(props.editor, mapping.value))
const adding = ref(false)
const draft = ref('')
const notice = ref('')
function change(key, add) {
  const control = effort.value
  if (!control.update(key, add)) {
    notice.value = 'Use a unique name starting with a letter, with letters, digits, underscores or hyphens.'
    return
  }
  mapping.value = { path: control.path, group: control.group }
  notice.value = !add && key === control.current ? 'Default reset to provider default.' : ''
  adding.value = false
  draft.value = ''
}
const emit = defineEmits(['save', 'cancel'])
const limits = ref([])
function submit() {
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
      <h4>Reasoning</h4>
      <span>Supported reasoning efforts</span>
      <div class="global-settings-actions">
        <template v-for="key in effort.options" :key="key">
          <button v-if="effort.editable" type="button" :aria-label="'Remove ' + key" @click="change(key, false)">{{ effortLabel(key) }} ×</button>
          <span v-else>{{ effortLabel(key) }}</span>
        </template>
        <button v-if="effort.editable && !adding" type="button" @click="adding = true">+ Add</button>
        <template v-if="adding && effort.editable">
          <input v-model.trim="draft" :list="listId" aria-label="New effort" placeholder="Effort name" @keydown.enter.prevent="change(draft, true)" />
          <datalist :id="listId"><option v-for="level in ['none','minimal','low','medium','high','xhigh','max','ultra'].filter(v => !effort.options.includes(v))" :key="level">{{ level }}</option></datalist>
          <button type="button" @click="change(draft, true)">Add</button>
          <button type="button" @click="adding = false; draft = ''; notice = ''">Cancel</button>
        </template>
      </div>
      <small v-if="notice" role="status">{{ notice }}</small>
      <label v-if="effort.editable">Default reasoning effort
        <select :value="effort.current" @change="effort.select($event.target.value); notice = ''">
          <option value="">Provider default</option>
          <option v-if="effort.current && !effort.options.includes(effort.current)" :value="effort.current">{{ effort.current }} (existing)</option>
          <option v-for="key in effort.options" :key="key" :value="key">{{ effortLabel(key) }}</option>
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
.preset-effort .global-settings-actions button { border-radius: 999px; padding: 4px 10px; font-size: 12px; }
.preset-effort .global-settings-actions input { width: 130px; }
</style>
