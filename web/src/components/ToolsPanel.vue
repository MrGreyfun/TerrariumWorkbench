<script setup>
import { computed, ref } from 'vue'
import UiIcon from './UiIcon.vue'
import { toolCounts, toolGroups } from '../stores/tools.js'

// The on/off state by tool name; the adapter's tool list supplies the rest.
const enabled = defineModel({ type: Object, required: true })
const props = defineProps({ tools: { type: Array, required: true } })
const query = ref('')
const counts = computed(() => toolCounts(props.tools, enabled.value))
const groups = computed(() => toolGroups(props.tools, query.value))
</script>

<template>
  <div class="tools-panel">
    <div class="tools-head">
      <label class="tools-search">
        <UiIcon name="search" />
        <input v-model="query" type="search" placeholder="Search tools" aria-label="Search tools" @keydown.enter.prevent>
      </label>
      <span class="tools-count">{{ counts.on }} on · {{ counts.off }} off</span>
    </div>
    <p class="tools-note">
      A turned-off tool leaves the model’s catalog, is refused when it is called anyway, and is saved with the
      session. Sub-agents keep their own tool lists.
    </p>
    <p v-if="!groups.length" role="status">No tools match.</p>
    <section v-for="group in groups" :key="group.kind" class="tools-group">
      <h3>{{ group.label }} <small>{{ group.tools.length }}</small></h3>
      <div class="tools-grid">
        <div v-for="tool in group.tools" :key="tool.name" class="tool-row" :class="{ off: !enabled[tool.name] }">
          <label class="check-field">
            <input v-model="enabled[tool.name]" type="checkbox">
            <span>{{ tool.name }}</span>
          </label>
          <p v-if="tool.description" class="tool-description" :title="tool.description">{{ tool.description }}</p>
          <p v-if="tool.warning && !enabled[tool.name]" class="tool-warning">{{ tool.warning }}</p>
        </div>
      </div>
    </section>
  </div>
</template>
