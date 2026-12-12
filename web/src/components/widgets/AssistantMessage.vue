<script setup>
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { blockIdsFor } from '../../ktui/blockId.js'
import { splitMarkup } from '../../ktui/markup.js'
import MarkdownText from '../MarkdownText.vue'
import WidgetBlock from './WidgetBlock.vue'

const props = defineProps({ row: Object, chat: Object, visible: Boolean })
defineEmits(['preview', 'resize'])

const streaming = computed(() => Boolean(props.chat.streamingId
  && props.chat.streamingId === (props.row.streamKey || props.row.turn)))
const segments = shallowRef([])
let timer
let lastRender = 0

function render() {
  timer = null
  lastRender = performance.now()
  const parts = splitMarkup(props.row.content, { holdPartial: streaming.value })
  const ids = blockIdsFor(parts)
  segments.value = parts.map((part, index) => ({
    ...part, block: ids[index], streaming: streaming.value && !part.closed,
  }))
}

// Coalesce token bursts, but draw the first preview and final reply immediately.
watch([() => props.row.content, streaming, () => props.visible], () => {
  const delay = 64 - (performance.now() - lastRender)
  if (!props.visible || !streaming.value || !lastRender || delay <= 0) {
    clearTimeout(timer)
    timer = null
    if (props.visible) render()
  } else if (!timer) {
    timer = setTimeout(render, delay)
  }
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <template v-for="(part, index) in segments" :key="index">
    <MarkdownText v-if="part.kind === 'markdown'" :content="part.text" preview-images @preview="$emit('preview', $event)" />
    <WidgetBlock v-else-if="visible" :chat="chat" :row="row" :part="part" @resize="$emit('resize')" />
  </template>
</template>
