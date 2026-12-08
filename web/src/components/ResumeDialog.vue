<script setup>
import { onMounted, ref } from 'vue'
import { request } from '../api/kt.js'

const props = defineProps({ session: Object, resume: Function })
const emit = defineEmits(['close'])
const dialog = ref()
const preflight = ref(null)
const busy = ref(false)
const error = ref('')

async function check() {
  busy.value = true
  error.value = ''
  try {
    preflight.value = await request(`/api/sessions/${encodeURIComponent(props.session.saved_name)}/resume/preflight`, {
      method: 'POST', body: {},
    })
  } catch (failure) { error.value = failure.message }
  finally { busy.value = false }
}

onMounted(() => {
  dialog.value.showModal()
  void check()
})

async function resumeSession() {
  busy.value = true
  error.value = ''
  try {
    await props.resume(props.session)
    emit('close')
  } catch (failure) { error.value = failure.message }
  finally { busy.value = false }
}
</script>

<template>
  <dialog ref="dialog" class="dialog" @cancel.prevent="emit('close')">
    <div class="dialog-title">
      <h2>Resume {{ session.config_name }}</h2>
      <button class="icon-button" aria-label="Close" @click="emit('close')">×</button>
    </div>
    <div class="form-stack">
      <p v-if="!preflight?.members?.length">Saved working directory <strong>{{ session.pwd || 'Unavailable' }}</strong></p>
      <div v-for="member in preflight?.members || []" :key="member.creature_id" class="preview">
        <strong>{{ session.creatures.find(node => node.creature_id === member.creature_id)?.name || 'Creature' }}</strong>
        <small>{{ member.saved_pwd || 'No saved directory' }}</small>
      </div>
      <p v-if="preflight && !preflight.ready" class="error" role="alert">
        Restore the missing working directories and check again to resume this session.
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button @click="emit('close')">Cancel</button>
        <button v-if="!preflight?.ready" :disabled="busy" @click="check">Check directories</button>
        <button class="primary" :disabled="busy || !preflight?.ready" @click="resumeSession">Resume</button>
      </div>
    </div>
  </dialog>
</template>
