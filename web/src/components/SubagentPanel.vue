<script setup>
import { computed, ref, watch } from 'vue'
import UiIcon from './UiIcon.vue'
import { subagentBody, subagentForm, subagentProblem } from '../stores/subagents.js'

const props = defineProps({
  subagents: { type: Array, required: true }, tools: { type: Array, required: true },
  busy: Boolean, disabled: Boolean,
})
const emit = defineEmits(['save'])
const SOURCE = { fork: 'Fork', builtin: 'Built-in', custom: 'Custom', package: 'Package' }
// null shows the list; '' creates a new sub-agent; a name edits that one.
const editing = ref(null)
const form = ref(subagentForm(null))
const query = ref('')
const fault = ref('')
const matching = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return props.tools.filter(tool => !needle || `${tool.name} ${tool.description || ''}`.toLowerCase().includes(needle))
})

function open(name, subagent) {
  editing.value = name
  form.value = subagentForm(subagent)
  query.value = ''
  fault.value = ''
}

function close() {
  editing.value = null
  fault.value = ''
}

function submit() {
  const body = subagentBody(form.value)
  const problem = subagentProblem(body, {
    existing: props.subagents.map(item => item.name),
    loaded: props.tools.map(tool => tool.name),
    replacing: editing.value || null,
  })
  if (problem) {
    fault.value = problem
    return
  }
  fault.value = ''
  emit('save', { body, replacing: editing.value || null })
}

// A complaint about a draft goes away as soon as the draft changes.
watch(form, () => { fault.value = '' }, { deep: true })

defineExpose({ close })
</script>

<template>
  <div class="subagent-panel">
    <template v-if="editing === null">
      <p class="subagent-note">
        A sub-agent runs its own loop with the tools you give it. Built-in sub-agents and fork are read-only; to
        change one, create a custom sub-agent.
      </p>
      <ul class="subagent-list">
        <li v-for="item in subagents" :key="item.name" class="subagent-item">
          <div class="subagent-item-head">
            <strong>{{ item.name }}</strong>
            <span class="subagent-source" :class="item.source">{{ SOURCE[item.source] || item.source }}</span>
            <span v-if="item.can_modify" class="subagent-flag">can modify files</span>
            <span v-if="item.interactive" class="subagent-flag">interactive</span>
            <button v-if="item.editable" type="button" class="text-button" :disabled="busy || disabled" :aria-label="`Edit ${item.name}`" @click="open(item.name, item)">Edit</button>
          </div>
          <p class="subagent-description">{{ item.description }}</p>
          <p class="subagent-tools">
            <span v-for="tool in item.tools" :key="tool">{{ tool }}</span>
            <em v-if="!item.tools.length">No tools</em>
          </p>
        </li>
      </ul>
      <button type="button" class="primary subagent-add" :disabled="busy || disabled" @click="open('', null)">Add sub-agent</button>
    </template>
    <div v-else class="subagent-form">
      <label>Name
        <input
          v-model="form.name" :disabled="editing !== ''" placeholder="runner" autocomplete="off"
          @keydown.enter.prevent="submit"
        >
      </label>
      <label>Description
        <textarea v-model="form.description" rows="2" placeholder="What this sub-agent does, in one sentence." />
      </label>
      <fieldset class="subagent-picker">
        <legend>Tools</legend>
        <label class="tools-search">
          <UiIcon name="search" />
          <input v-model="query" type="search" placeholder="Search loaded tools" aria-label="Search loaded tools" @keydown.enter.prevent>
        </label>
        <div class="subagent-options">
          <label v-for="tool in matching" :key="tool.name" class="check-field" :title="tool.description">
            <input v-model="form.tools" type="checkbox" :value="tool.name">
            <span>{{ tool.name }}</span>
          </label>
        </div>
        <p v-if="!matching.length" role="status">No loaded tools match.</p>
      </fieldset>
      <label class="check-field"><input v-model="form.can_modify" type="checkbox"> <span>May modify files</span></label>
      <p class="subagent-hint">This tells the sub-agent it may change files. What it can do depends on the tools above.</p>
      <label class="check-field"><input v-model="form.interactive" type="checkbox"> <span>Keep open for follow-up messages</span></label>
      <label>System instructions
        <textarea v-model="form.system_prompt" rows="4" placeholder="Optional. What this sub-agent is for and how it should answer." />
      </label>
      <p v-if="fault" class="error" role="alert">{{ fault }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="close">Cancel</button>
        <button type="button" class="primary" :disabled="busy || disabled" @click="submit">{{ editing ? 'Save sub-agent' : 'Create sub-agent' }}</button>
      </div>
    </div>
  </div>
</template>
