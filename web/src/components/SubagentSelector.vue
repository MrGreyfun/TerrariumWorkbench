<script setup>
import { computed, useId } from 'vue'

const props = defineProps({ runs: Array, selected: String, name: String })
const emit = defineEmits(['select'])
const listId = useId()

// Runs are listed by name; a name used by several runs also shows the run's place among them.
const options = computed(() => {
  const counts = new Map()
  for (const run of props.runs) counts.set(run.name, (counts.get(run.name) || 0) + 1)
  const seen = new Map()
  return [
    { id: null, label: 'main', state: '' },
    ...props.runs.map(run => {
      const index = (seen.get(run.name) || 0) + 1
      seen.set(run.name, index)
      return { id: run.jobId, label: counts.get(run.name) > 1 ? `${run.name} #${index}` : run.name, state: run.state }
    }),
  ]
})

function onKey(event) {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const index = options.value.findIndex(option => option.id === props.selected)
  const next = { ArrowUp: Math.max(0, index - 1), ArrowDown: Math.min(options.value.length - 1, index + 1), Home: 0, End: options.value.length - 1 }[event.key]
  emit('select', options.value[next].id)
}
</script>

<template>
  <div
    class="subagent-selector nodrag nowheel" role="listbox" tabindex="0" :aria-label="`${name} and its sub-agents`"
    :aria-activedescendant="`${listId}-${selected || 'main'}`" @keydown="onKey"
  >
    <span
      v-for="option in options" :id="`${listId}-${option.id || 'main'}`" :key="option.id || 'main'" role="option"
      class="subagent-option" :class="{ active: option.id === selected }" :aria-selected="option.id === selected"
      @click="emit('select', option.id)"
    >
      {{ option.label }}<span v-if="option.state" class="subagent-state" :class="option.state">{{ option.state }}</span>
    </span>
  </div>
</template>
