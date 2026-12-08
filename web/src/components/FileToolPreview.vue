<script setup>
import { computed, ref } from 'vue'

const props = defineProps({ preview: Object, title: String, path: String, totals: Object, written: Boolean })
const expanded = ref(false)
const wrap = ref(false)
const copyStatus = ref('')
const folded = computed(() => !expanded.value && props.preview.lines.length > 24)
const ends = computed(() => folded.value ? [props.preview.lines.slice(0, 8), props.preview.lines.slice(-8)] : [props.preview.lines])
const numbers = computed(() => props.preview.lines.some(line => line.number != null))
const name = computed(() => props.path?.split(/[/\\]/).at(-1))

async function copy() {
  try {
    await navigator.clipboard.writeText(props.preview.copy)
    copyStatus.value = 'Copied'
  } catch {
    copyStatus.value = 'Could not copy'
  }
}
</script>

<template>
  <section class="file-tool-preview" :aria-label="title">
    <header class="file-preview-header">
      <span class="file-preview-title" :title="path">{{ title }}<template v-if="name"> · {{ name }}</template></span>
      <span v-if="totals" class="tool-diff-totals"><span class="added">+{{ totals.added }}</span> <span class="removed">-{{ totals.removed }}</span></span>
      <button type="button" class="text-button" :aria-pressed="wrap" @click="wrap = !wrap">Wrap</button>
      <button type="button" class="text-button" :disabled="!preview.copy" @click="copy">{{ preview.partial ? 'Copy preview' : preview.diff ? 'Copy diff' : 'Copy content' }}</button>
    </header>
    <p v-if="copyStatus" class="file-preview-notice" role="status">{{ copyStatus }}</p>
    <div class="file-preview-scroll" :class="{ 'wrap-file-preview': wrap }">
      <template v-for="(group, part) in ends" :key="part">
        <button v-if="part" type="button" class="text-button file-preview-more" @click="expanded = true">Show {{ preview.lines.length - 16 }} more lines</button>
        <pre v-if="group.length" class="file-preview-code tool-code" tabindex="0" :aria-label="title"><code><template v-for="(line, index) in group" :key="index"><span class="file-preview-row" :class="line.kind" :data-number="numbers ? line.number ?? '' : null" :data-marker="written ? '+' : null">{{ line.text }}</span>{{ index < group.length - 1 ? '\n' : '' }}</template></code></pre>
      </template>
      <p v-if="!preview.lines.length" class="file-preview-notice">Empty file</p>
    </div>
    <p v-if="preview.partial" class="file-preview-notice">{{ preview.notice || 'Partial result' }}</p>
  </section>
</template>
