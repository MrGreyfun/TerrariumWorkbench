<script setup>
import { computed, ref, watch } from 'vue'
import { promptSource, visiblePromptLines } from '../stores/promptSource.js'
import UiIcon from './UiIcon.vue'

const props = defineProps({
  text: { type: String, required: true },
  ranges: Array,
  label: { type: String, required: true },
})
const collapsed = ref(new Set())
const lines = computed(() => promptSource(props.text, props.ranges))
const visible = computed(() => visiblePromptLines(lines.value, collapsed.value))

function toggle(line) {
  if (collapsed.value.has(line)) collapsed.value.delete(line)
  else collapsed.value.add(line)
}

watch(() => props.text, () => collapsed.value.clear())
</script>

<template>
  <!-- Keep the template tags adjacent so the pre contains only the source whitespace. -->
  <pre class="prompt-source" tabindex="0" :aria-label="label"><template v-for="row in visible" :key="row.line"><span
    v-if="row.fold" class="prompt-source-heading" :class="{ 'is-folded': collapsed.has(row.line) }"
  ><button
    type="button" class="prompt-source-fold" :aria-expanded="!collapsed.has(row.line)"
    :aria-label="`${collapsed.has(row.line) ? 'Expand' : 'Collapse'} ${row.fold.label}`" @click="toggle(row.line)"
  ><UiIcon name="chevron" /></button>{{ row.text }}</span><template v-else>{{ row.text }}</template>{{ row.eol }}</template></pre>
</template>
