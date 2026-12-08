<script setup>
import { computed, onBeforeUnmount, ref, useId } from 'vue'
import { selectPath } from '../api/kt.js'

const path = defineModel({ type: String, required: true })
const props = defineProps({
  label: { type: String, required: true },
  kind: { type: String, default: 'directory' },
  directory: String,
  placeholder: String,
  suggestedName: String,
  required: Boolean,
  disabled: Boolean,
  optional: Boolean,
})
const id = useId()
const error = ref('')
const choosing = ref(false)
const buttonLabel = computed(() => ({ file: 'Choose file…', directory: 'Choose folder…', save: 'Save as…' })[props.kind])
let controller

onBeforeUnmount(() => controller?.abort())

async function choose() {
  if (choosing.value) return
  const originalPath = path.value
  const directory = props.directory
  controller = new AbortController()
  choosing.value = true
  error.value = ''
  try {
    const selected = await selectPath(props.kind, originalPath?.trim() || props.suggestedName, directory, controller.signal)
    if (selected && path.value === originalPath && props.directory === directory) path.value = selected
  } catch (failure) {
    if (failure.name !== 'AbortError') error.value = failure.message
  } finally {
    choosing.value = false
    controller = null
  }
}
</script>

<template>
  <div class="path-field">
    <label :for="id">{{ label }} <span v-if="optional">(optional)</span></label>
    <div class="path-control">
      <input
        :id="id" v-model="path" :required="required" :disabled="disabled" :placeholder="placeholder"
        :title="path || placeholder" :aria-describedby="error ? `${id}-error` : undefined" @input="error = ''"
      >
      <button type="button" :disabled="disabled || choosing" :aria-label="`${label}, ${buttonLabel}`" @click="choose">
        {{ choosing ? 'Opening…' : buttonLabel }}
      </button>
    </div>
    <p v-if="error" :id="`${id}-error`" class="error" role="alert">{{ error }}</p>
  </div>
</template>
