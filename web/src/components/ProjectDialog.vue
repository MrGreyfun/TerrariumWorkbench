<script setup>
import { onMounted, ref } from 'vue'
import PathField from './PathField.vue'

const props = defineProps({ save: Function })
const emit = defineEmits(['close'])
const dialog = ref()
const path = ref('')
const error = ref('')
const busy = ref(false)
onMounted(() => dialog.value.showModal())

async function submit() {
  if (busy.value || !path.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    await props.save(path.value.trim())
    emit('close')
  } catch (failure) {
    error.value = failure.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="dialog" @cancel.prevent="emit('close')">
    <div class="dialog-title">
      <h2>Add project</h2>
      <button class="icon-button" aria-label="Close dialog" @click="emit('close')">×</button>
    </div>
    <form class="form-stack" @submit.prevent="submit">
      <PathField v-model="path" label="Project folder" placeholder="Path to an existing folder" :disabled="busy" required />
      <p>The folder is the default working directory for new sessions in this project.</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" @click="emit('close')">Cancel</button>
        <button type="submit" class="primary" :disabled="busy">Add project</button>
      </div>
    </form>
  </dialog>
</template>
