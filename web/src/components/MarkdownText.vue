<script setup>
import { computed } from 'vue'
import { renderMarkdown } from '../markdown.js'

const props = defineProps({ content: String, previewImages: Boolean })
const emit = defineEmits(['preview'])
const html = computed(() => renderMarkdown(props.content, props.previewImages))

function preview(event) {
  if (!props.previewImages) return
  const image = event.target.closest('.markdown-image-preview')?.querySelector('img')
  if (image) emit('preview', { url: image.currentSrc || image.src, name: image.alt || 'Image' })
}
</script>

<template>
  <div class="markdown-text" v-html="html" @click="preview" />
</template>
