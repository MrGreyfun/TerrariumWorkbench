<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import PromptSource from './PromptSource.vue'
import UiIcon from './UiIcon.vue'
import { promptDocument } from '../stores/promptDocument.js'

const base = defineModel({ type: String, required: true })
const props = defineProps({ sections: Object, loading: Boolean, error: String })
const editor = ref()
const variablesId = useId()
const hoveredVariable = ref('')
const focusedVariable = ref('')
const copied = ref('')
const prompt = computed(() => promptDocument(props.sections))
let lastSelection
let copiedTimer

function grow() {
  const field = editor.value
  if (!field) return
  const scrollTop = field.scrollTop
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight}px`
  field.scrollTop = scrollTop
}

function rememberSelection({ selectionStart, selectionEnd }) {
  lastSelection = { start: selectionStart, end: selectionEnd }
}

function rememberEditorSelection() {
  const field = editor.value
  if (field === field.ownerDocument.activeElement) rememberSelection(field)
}

function variableText(name) {
  return `{{ ${name} }}`
}

function insertVariable(name) {
  const field = editor.value
  const focused = field === field.ownerDocument.activeElement
  const start = focused ? field.selectionStart : lastSelection?.start ?? field.value.length
  const end = focused ? field.selectionEnd : lastSelection?.end ?? start
  field.setRangeText(variableText(name), start, end, 'end')
  rememberSelection(field)
  base.value = field.value
  field.focus({ preventScroll: true })
  if (field.selectionEnd === field.value.length) field.scrollTop = field.scrollHeight
}

async function copy(part) {
  try {
    await navigator.clipboard.writeText(part.text)
    copied.value = part.id
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = '' }, 1500)
  } catch { copied.value = '' }
}

onMounted(grow)
onUnmounted(() => clearTimeout(copiedTimer))
watch(base, () => nextTick(grow))
</script>

<template>
  <div class="prompt-document">
    <div v-if="sections?.variables?.length" class="prompt-variables" role="group" :aria-labelledby="variablesId">
      <div class="prompt-variable-heading">
        <span :id="variablesId">Insert variable</span>
        <div class="prompt-variable-hints">
          <small
            v-for="(variable, index) in sections.variables" :id="`${variablesId}-${index}`" :key="variable.name"
            :class="{ visible: variable.name === (hoveredVariable || focusedVariable) }"
          >{{ variable.description }}</small>
        </div>
      </div>
      <div class="prompt-variable-list">
        <button
          v-for="(variable, index) in sections.variables" :key="variable.name" type="button" class="prompt-variable-button"
          :aria-describedby="`${variablesId}-${index}`" @pointerdown="rememberEditorSelection"
          @mouseenter="hoveredVariable = variable.name" @mouseleave="hoveredVariable = ''"
          @focus="focusedVariable = $event.currentTarget.matches(':focus-visible') ? variable.name : ''"
          @blur="focusedVariable = ''" @click="insertVariable(variable.name)"
        ><code>{{ variableText(variable.name) }}</code></button>
      </div>
    </div>
    <textarea
      ref="editor" v-model="base" class="prompt-base" rows="6" aria-label="System prompt"
      @input="grow" @focus="rememberSelection($event.currentTarget)" @select="rememberSelection($event.currentTarget)"
      @blur="rememberSelection($event.currentTarget)"
    />
    <p v-if="prompt.overridden" class="prompt-note" role="status">
      An external host replaced this prompt. Your edits take effect once the override is removed.
    </p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="prompt-note" role="status">Loading the rest of the prompt…</p>
    <template v-else>
      <p v-if="prompt.incomplete" class="prompt-note" role="status">Some runtime sections are unavailable.</p>
      <p v-if="prompt.locked.length" class="prompt-note">
        The following sections are read-only because the agent runtime updates them automatically.
      </p>
      <details v-for="part in prompt.locked" :key="part.id" class="prompt-locked">
        <summary>
          <UiIcon name="lock" />
          <span>{{ part.title }}</span>
          <small>{{ part.text.length.toLocaleString() }} chars</small>
          <span v-if="part.flag" class="inspector-flag">{{ part.flag }}</span>
        </summary>
        <div class="prompt-locked-body">
          <button type="button" class="text-button" @click="copy(part)">{{ copied === part.id ? 'Copied' : 'Copy' }}</button>
          <PromptSource :text="part.text" :ranges="part.ranges" :label="part.title" />
        </div>
      </details>
    </template>
  </div>
</template>
