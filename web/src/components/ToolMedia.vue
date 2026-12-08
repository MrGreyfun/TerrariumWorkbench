<script setup>
import { reactive } from 'vue'

defineProps({ items: { type: Array, default: () => [] } })
const emit = defineEmits(['preview'])
const unavailable = reactive(new Set())
</script>

<template>
  <div v-if="items.length" class="tool-media message-images">
    <div v-for="(item, index) in items" :key="item.url || index" class="tool-media-item" :class="item.kind">
      <button v-if="item.kind === 'image' && item.url && !unavailable.has(item.url)" type="button" class="image-thumbnail" :aria-label="`Preview ${item.name || 'image'}`" @click="emit('preview', { ...item, name: item.name || 'Tool image' })">
        <img :src="item.url" :alt="item.name || 'Tool image'" loading="lazy" @error="unavailable.add(item.url)" />
      </button>
      <video v-else-if="item.kind === 'video' && item.url && !unavailable.has(item.url)" :src="item.url" :aria-label="item.name || 'Tool video'" controls playsinline preload="metadata" @error="unavailable.add(item.url)" />
      <template v-else>
        <span class="tool-file-name" :title="item.path">{{ item.name || (item.kind === 'file' ? 'File' : item.kind) }}</span>
        <pre v-if="item.content" class="tool-code tool-file-content" tabindex="0">{{ item.content }}</pre>
        <span v-else-if="!item.download || item.kind !== 'file'" class="tool-empty">Preview unavailable.</span>
      </template>
      <a v-if="item.download" :href="item.url" :download="item.name || ''" :aria-label="`Download ${item.name || item.kind}`">
        Download
      </a>
    </div>
  </div>
</template>
