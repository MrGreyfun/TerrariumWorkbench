<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onErrorCaptured, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { convertMarkup } from '../../ktui/markup.js'
import { repairSpec } from '../../ktui/repair.js'
import UiIcon from '../UiIcon.vue'
import { appContext, hasParkedFrame } from './appFrames.js'
import AppFrame from './AppFrame.vue'
import './chatUi.css'

const UiTree = defineAsyncComponent(() => import('../../ktui/UiTree.vue'))
const props = defineProps({ chat: Object, row: Object, part: Object })
const emit = defineEmits(['resize', 'wait-visible'])
const panel = ref()
const expandButton = ref()
const expanded = ref(false)
const active = ref(false)
const app = computed(() => props.row.renderer === 'kt.app')
provide(appContext, { row: props.row, block: computed(() => props.part?.block), expanded })
const spec = shallowRef()
const problem = ref('')
const skipped = ref(0)
const streaming = computed(() => props.part?.streaming)
const stateKey = computed(() => props.row.eventId || `${props.row.turn}:${props.part.block}`)
const stateError = computed(() => props.chat.ui.errors.get(stateKey.value))
const sending = computed(() => props.chat.ui.sending.has(stateKey.value))
const widget = computed(() => ({
  spec: spec.value, state: props.chat.ui.stateFor(props.row, props.part?.block),
  closed: Boolean(props.row.closed || streaming.value), streaming: streaming.value,
}))
const host = {
  setState: patch => props.chat.ui.setState(props.row, props.part?.block, patch),
  send: (name, data, origin) => props.chat.ui.send(props.row, name, data, origin),
  say: text => props.chat.ui.say(text),
  get sayBlocked() { return props.chat.submitting ? 'Sending a message…' : '' },
}

// Keep the last drawable tree while a token or an expression is incomplete.
watch([active, () => props.part?.source, () => props.row.spec, streaming], () => {
  problem.value = ''
  if (!active.value || app.value) return
  try {
    const input = props.part ? convertMarkup(props.part.source, {
      dropOpenDiagram: streaming.value, holdOpenHtml: streaming.value,
    }) : props.row.spec
    const repaired = repairSpec(input)
    if (repaired.fatal.length) throw new Error(repaired.fatal[0].join(' — '))
    spec.value = repaired.spec
    skipped.value = repaired.skipped.length
  } catch (error) {
    if (!streaming.value) problem.value = error.message
  }
}, { immediate: true })

onErrorCaptured(error => {
  problem.value = error.message
  return false
})

// A native popover escapes the Vue Flow transform without moving the tree.
function toggleExpanded() {
  if (expanded.value) {
    panel.value.hidePopover()
    panel.value.removeAttribute('popover')
  } else {
    activate()
    panel.value.setAttribute('popover', 'manual')
    panel.value.showPopover()
  }
  expanded.value = !expanded.value
  expandButton.value.focus({ preventScroll: true })
}

function escape(event) {
  if (!expanded.value) return
  event.preventDefault()
  event.stopPropagation()
  toggleExpanded()
}

// Only offer a shortcut above the composer while the requested control is
// outside this chat's scroll window. Do not move the reader automatically.
watch([panel, () => props.row.awaiting], ([element, waiting], _, onCleanup) => {
  if (!element || !waiting) return
  const observer = new IntersectionObserver(([entry]) => emit('wait-visible', entry.isIntersecting), {
    root: element.closest('.chat-log'),
  })
  observer.observe(element)
  onCleanup(() => {
    observer.disconnect()
    emit('wait-visible', false)
  })
}, { flush: 'post' })

// Opening a long transcript must not execute every historical app or build
// every chart. Once opened, a block stays alive as the reader scrolls past.
let viewport
let observer
function activate() {
  viewport?.disconnect()
  active.value = true
}

onMounted(() => {
  observer = new ResizeObserver(() => { if (!expanded.value) emit('resize') })
  observer.observe(panel.value)
  if (hasParkedFrame(props.row) || !window.IntersectionObserver) {
    activate()
    return
  }
  viewport = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) activate()
  })
  viewport.observe(panel.value)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  viewport?.disconnect()
})
</script>

<template>
  <section ref="panel" class="chat-ui" :class="{ expanded, 'chat-app': app }" @keydown.esc="escape">
    <header class="chat-ui-bar">
      <UiIcon name="layers" />
      <span>{{ row.title || (app ? 'App' : 'Interactive') }}</span>
      <small v-if="streaming">Rendering…</small>
      <small v-else-if="row.closed">Closed</small>
      <small v-else-if="sending">Sending…</small>
      <small v-else-if="chat.ui.localOnly(row, part?.block)" title="KT did not provide a unique turn and branch. Reloading may discard these changes.">Local only</small>
      <small v-else-if="chat.ui.unsynced.has(stateKey)">Pending sync</small>
      <small v-else-if="row.awaiting">Waiting for input</small>
      <button ref="expandButton" type="button" :aria-label="expanded ? 'Collapse widget' : 'Expand widget'" :aria-expanded="expanded" @click="toggleExpanded">
        <UiIcon :name="expanded ? 'collapse' : 'expand'" />
      </button>
    </header>
    <div v-if="!active" class="chat-ui-placeholder" :class="{ canvas: row.surface === 'canvas' }" aria-hidden="true" />
    <details v-else-if="problem" class="chat-ui-problem">
      <summary>Could not display this block</summary>
      <p>{{ problem }}</p>
      <pre>{{ part?.source || JSON.stringify(row.spec, null, 2) }}</pre>
    </details>
    <AppFrame v-else-if="app" :widget="row" :host="host" :sending="sending" :delivery-error="stateError" />
    <UiTree v-else-if="spec" :widget="widget" :host="host" />
    <p v-if="stateError" class="chat-ui-note" role="status">{{ stateError }}</p>
    <p v-else-if="skipped && !streaming && !problem" class="chat-ui-note">Some elements could not be displayed.</p>
  </section>
</template>
