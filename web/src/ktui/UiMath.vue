<script setup>
import { computed } from 'vue'
import katex from 'katex'
import 'katex/dist/katex.min.css'

const props = defineProps({ value: String, display: Boolean })
const math = computed(() => katex.renderToString(props.value, {
  displayMode: props.display, throwOnError: false, trust: false, strict: 'ignore',
}))
</script>

<template>
  <div class="ktui-math" :class="{ 'ktui-math-display': display }" v-html="math" />
</template>
