<script setup>
import { computed } from 'vue'
import { blockIdsFor } from '../../ktui/blockId.js'
import { splitMarkup } from '../../ktui/markup.js'
import MarkdownText from '../MarkdownText.vue'
import WidgetBlock from './WidgetBlock.vue'

const props = defineProps({ row: Object, chat: Object, visible: Boolean })
defineEmits(['preview', 'resize'])

const segments = computed(() => {
  const { row, chat } = props
  const streaming = Boolean(chat.streamingId && chat.streamingId === (row.streamKey || row.turn))
  const parts = splitMarkup(row.content, { holdPartial: streaming })
  const ids = blockIdsFor(parts)
  return parts.map((part, index) => ({ ...part, block: ids[index], streaming: streaming && !part.closed }))
})
</script>

<template>
  <template v-for="(part, index) in segments" :key="index">
    <MarkdownText v-if="part.kind === 'markdown'" :content="part.text" preview-images @preview="$emit('preview', $event)" />
    <WidgetBlock v-else-if="visible" :chat="chat" :row="row" :part="part" @resize="$emit('resize')" />
  </template>
</template>
