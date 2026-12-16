<script setup>
import { onMounted, ref } from 'vue'
import TokenLimit from './TokenLimit.vue'

defineProps({ editor: Object, advancedFields: Array, busy: Boolean })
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
      <label>Reasoning effort<input v-model="editor.reasoning_effort" placeholder="Provider default" /></label>
      <label>Service tier<input v-model="editor.service_tier" placeholder="Provider default" /></label>
    </div>
    <details class="global-settings-advanced">
      <summary>Advanced model settings</summary>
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
