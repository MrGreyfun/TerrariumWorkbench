<script setup>
import { nextTick, ref } from 'vue'

const dialog = ref()
const stage = ref()
const image = ref(null)
const actualSize = ref(false)
let trigger

async function open(item) {
  if (!item?.url) return
  trigger = document.activeElement
  image.value = item
  actualSize.value = false
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
  stage.value?.scrollTo(0, 0)
}

function toggleSize() {
  actualSize.value = !actualSize.value
  stage.value?.scrollTo(0, 0)
}

function restoreFocus() {
  image.value = null
  if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  trigger = null
}

defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="chat-image-dialog" :aria-label="image?.name || 'Image preview'" @close="restoreFocus" @click.self="dialog.close()">
    <div v-if="image" class="image-viewer">
      <div class="image-viewer-toolbar">
        <button type="button" @click="toggleSize">{{ actualSize ? 'Fit to window' : 'Actual size (100%)' }}</button>
        <button type="button" aria-label="Close image preview" autofocus @click="dialog.close()">×</button>
      </div>
      <div ref="stage" class="image-viewer-stage" :class="{ 'actual-size': actualSize }" tabindex="0" aria-label="Image">
        <img :src="image.url" :alt="image.name || 'Image'" />
      </div>
    </div>
  </dialog>
</template>
