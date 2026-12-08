<script setup>
import { onMounted, ref } from 'vue'
import { request } from '../api/kt.js'

const props = defineProps({ graphId: String })
const emit = defineEmits(['close', 'created'])
const dialog = ref()
const name = ref('')
const description = ref('')
const busy = ref(false)
const error = ref('')
onMounted(() => dialog.value.showModal())

async function createChannel() {
  if (!name.value.trim() || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await request(`/api/sessions/topology/${encodeURIComponent(props.graphId)}/channels`, {
      method: 'POST', body: { name: name.value.trim(), description: description.value, channel_type: 'broadcast' },
    })
    emit('created', name.value.trim())
  } catch (failure) {
    error.value = failure.message
  } finally { busy.value = false }
}
</script>

<template>
  <dialog ref="dialog" class="dialog" @cancel.prevent="emit('close')">
    <div class="dialog-title"><h2>New Channel</h2><button class="icon-button" aria-label="Close" @click="emit('close')">×</button></div>
    <form class="form-stack" @submit.prevent="createChannel">
      <p>Messages sent to this Channel reach all its listeners.</p>
      <label>Name<input v-model="name" required placeholder="e.g. review"></label>
      <label>Description <span>(optional)</span><input v-model="description"></label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" @click="emit('close')">Cancel</button>
        <button type="submit" class="primary" :disabled="busy">Create Channel</button>
      </div>
    </form>
  </dialog>
</template>
