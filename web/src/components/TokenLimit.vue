<script setup>
import { ref } from 'vue'
import { parseTokenLimit } from '../stores/tokenLimit.js'

const model = defineModel()
const props = defineProps({ required: Boolean })
const focused = ref(false)
const invalid = ref(false)
const field = ref()

function normalize() {
  const raw = field.value.value.trim()
  const empty = raw === '' && !props.required
  const value = empty ? '' : parseTokenLimit(raw)
  invalid.value = value === null
  if (!invalid.value) model.value = value
  return !invalid.value
}
defineExpose({ normalize })
</script>

<template>
  <label>
    <slot />
    <input ref="field" v-model="model" :required="required" :aria-invalid="invalid" @focus="focused = true"
      @input="invalid = false" @blur="focused = false; normalize()" />
    <small v-if="invalid" role="alert">Enter a positive whole token count, e.g. 128K or 1,000,000.</small>
    <small v-else-if="focused">Supports K and M, e.g. 128K or 1M</small>
  </label>
</template>
