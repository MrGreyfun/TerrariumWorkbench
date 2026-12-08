<script setup>
import { computed } from 'vue'
import { highlight } from '../highlight.js'

const props = defineProps({
  code: { type: String, default: '' },
  language: { type: String, default: 'json' },
  wrap: { type: Boolean, default: true },
  truncated: Boolean,
})
const html = computed(() => highlight(props.code, props.language))
</script>

<template>
  <pre class="code-block" :class="{ nowrap: !wrap }"><code v-html="html" /><span v-if="truncated" class="code-ellipsis">…</span></pre>
</template>
