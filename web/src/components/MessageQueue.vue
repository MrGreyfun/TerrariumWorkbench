<script setup>
import { nextTick, ref } from 'vue'
import UiIcon from './UiIcon.vue'

const props = defineProps({
  queue: { type: Object, required: true },
  action: { type: Function, required: true },
  canSteer: Boolean,
})
const editors = ref([])
const busy = message => message.status === 'sending' || props.queue.busy.has(message.id)
const imageLabel = count => `${count} ${count === 1 ? 'image' : 'images'}`

async function edit(message) {
  props.queue.editing = { id: message.id, text: message.text }
  await nextTick()
  editors.value[0]?.focus()
}

async function save(message) {
  const draft = props.queue.editing
  if (await props.action(message.id, 'edit', draft.text) && props.queue.editing === draft) {
    props.queue.editing = null
  }
}
</script>

<template>
  <details class="message-queue" open>
    <summary>
      <UiIcon name="queue" />
      <span>{{ queue.messages.length }} queued {{ queue.messages.length === 1 ? 'message' : 'messages' }}</span>
      <span class="queue-chevron" aria-hidden="true" />
    </summary>
    <ol class="queue-list">
      <li v-for="(message, index) in queue.messages" :key="message.id" class="queue-message">
        <template v-if="queue.editing?.id === message.id">
          <textarea
            ref="editors" v-model="queue.editing.text" rows="2" :aria-label="`Edit queued message ${index + 1}`"
            :disabled="busy(message)" @keydown.esc.stop.prevent="queue.editing = null"
          />
          <div class="queue-actions queue-edit-actions">
            <span v-if="message.image_count" class="queue-images">{{ imageLabel(message.image_count) }}</span>
            <button type="button" class="text-button" @click="queue.editing = null">Cancel edit</button>
            <button type="button" :disabled="busy(message) || !queue.editing.text.trim() && !message.image_count" @click="save(message)">
              {{ message.status === 'failed' ? 'Save and retry' : 'Save' }}
            </button>
          </div>
        </template>
        <template v-else>
          <div class="queue-message-content">
            <span v-if="message.text" class="queue-message-text">{{ message.text }}</span>
            <span v-if="message.image_count" class="queue-images">{{ imageLabel(message.image_count) }}</span>
          </div>
          <div v-if="message.status === 'sending'" class="queue-sending" role="status">Sending…</div>
          <div v-else class="queue-actions">
            <button
              type="button" class="queue-steer" :aria-label="`Steer queued message ${index + 1}`"
              title="Send into the current turn" :disabled="!canSteer || busy(message)" @click="action(message.id, 'steer')"
            ><UiIcon name="steer" /> Steer</button>
            <button
              type="button" class="icon-button" :aria-label="`Edit queued message ${index + 1}`"
              title="Edit message" :disabled="busy(message)" @click="edit(message)"
            ><UiIcon name="edit" /></button>
            <button
              type="button" class="icon-button" :aria-label="`Withdraw queued message ${index + 1}`"
              title="Withdraw message" :disabled="busy(message)" @click="action(message.id, 'withdraw')"
            ><UiIcon name="close" /></button>
          </div>
        </template>
        <p v-if="message.error" role="alert" class="queue-error">{{ message.error }}</p>
      </li>
    </ol>
  </details>
</template>
