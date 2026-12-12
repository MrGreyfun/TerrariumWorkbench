<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { requestAppDocument } from '../../api/kt.js'
import { createAppBridge } from '../../ktui/appBridge.js'
import { buildSrcdoc, cleanHosts, readTheme } from '../../ktui/appDocument.js'
import { appContext, parkFrame, resumeFrame } from './appFrames.js'

const props = defineProps({
  widget: Object, host: Object, html: String, title: String, fixedHeight: Number, path: String,
  deliveryError: String, sending: Boolean,
})
const { row, block, expanded } = inject(appContext)
const container = ref()
const spec = computed(() => props.widget?.spec || {})
const title = computed(() => props.widget?.title || props.title || 'App')
const hosts = computed(() => props.host ? cleanHosts(spec.value.allowed_hosts) : [])
const version = computed(() => JSON.stringify([
  spec.value.sha256, spec.value.document_url, props.html ?? spec.value.html, hosts.value,
]))
const slot = computed(() => JSON.stringify([block.value, props.path]))
const canvas = computed(() => props.widget?.surface === 'canvas')
const mode = computed(() => expanded.value ? 'fullscreen' : canvas.value ? 'canvas' : 'chat')
const theme = readTheme()
const height = ref(220)
const frameHeight = computed(() => Math.max(80, Math.min(1200, props.fixedHeight || height.value)))
const error = ref('')
const scriptError = ref('')
const sent = ref('')
const loading = ref(true)
let frame
let bridge
let request
let observer
let listeners

function viewport() {
  return { mode: mode.value, width: container.value.clientWidth, height: container.value.clientHeight }
}

function init() {
  return {
    widgetId: props.widget?.eventId || '', title: title.value,
    state: props.widget?.state || {}, data: spec.value.data ?? null,
    theme, viewport: viewport(), locale: navigator.language,
  }
}

function openLink(url) {
  let destination
  try { destination = new URL(url) } catch { return }
  if (!['http:', 'https:'].includes(destination.protocol) || destination.username || destination.password) return
  if (window.confirm(`Open this external link?\n\n${destination.href}`)) {
    window.open(destination.href, '_blank', 'noopener,noreferrer')
  }
}

function attachBridge() {
  bridge = createAppBridge({
    getFrame: () => frame, getWidget: () => props.widget, getInit: init, host: props.host, openLink,
    onSent: name => { sent.value = name },
    onError: message => { scriptError.value = message },
    onResize: size => { height.value = Math.ceil(size) },
  })
  listeners = new AbortController()
  const options = { signal: listeners.signal }
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== 'null') return
    // postMessage also accepts cyclic objects and BigInt, but KT frames are JSON.
    try { JSON.stringify(event.data) } catch { return }
    bridge.handleMessage(event)
  }, options)
  window.addEventListener('blur', bridge.onWindowBlur, options)
  frame.addEventListener('mouseenter', () => bridge.setHovering(true), options)
  frame.addEventListener('mouseleave', () => bridge.setHovering(false), options)
  frame.addEventListener('focus', bridge.noteInteraction, options)
}

function detach() {
  request?.abort()
  listeners?.abort()
  bridge = null
  frame = null
}

async function load() {
  if (!container.value) return
  detach()
  container.value.replaceChildren()
  error.value = scriptError.value = sent.value = ''
  loading.value = true
  const saved = resumeFrame(row, slot.value, version.value, container.value)
  if (saved) {
    frame = saved.frame
    height.value = saved.height
    scriptError.value = saved.scriptError
    sent.value = saved.sent
    attachBridge()
    loading.value = false
    bridge.notify('kt/viewport', viewport())
    return
  }
  request = new AbortController()
  const { signal } = request
  try {
    const html = props.html ?? spec.value.html ?? await requestAppDocument(spec.value.document_url, spec.value.sha256, signal)
    if (signal.aborted) return
    if (typeof html !== 'string' || !html.trim()) throw new Error('No app document is available.')
    frame = document.createElement('iframe')
    frame.title = title.value
    frame.setAttribute('sandbox', 'allow-scripts allow-forms')
    frame.referrerPolicy = 'no-referrer'
    frame.srcdoc = buildSrcdoc({ html, hosts: hosts.value, init: init(), theme })
    attachBridge()
    container.value.append(frame)
  } catch (failure) {
    if (!signal.aborted) error.value = failure.message
  } finally {
    if (!signal.aborted) loading.value = false
  }
}

// Data, state and viewport changes must not reload the app document.
watch(version, load)
watch(title, value => { if (frame) frame.title = value })
watch(() => JSON.stringify(spec.value.data), () => bridge?.notify('kt/data', { data: spec.value.data ?? null }))
watch(() => JSON.stringify(props.widget?.state), () => bridge?.notify('kt/state', { state: props.widget.state }))
watch(mode, () => bridge?.notify('kt/viewport', viewport()), { flush: 'post' })

onMounted(() => {
  observer = new ResizeObserver(() => bridge?.notify('kt/viewport', viewport()))
  observer.observe(container.value)
  void load()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  if (frame) parkFrame(row, slot.value, {
    frame, version: version.value, height: height.value, scriptError: scriptError.value, sent: sent.value,
  })
  detach()
})
</script>

<template>
  <div class="app-frame" :class="{ 'app-canvas': canvas }">
    <p v-if="loading" class="chat-ui-note" role="status">Loading app…</p>
    <div v-else-if="error" class="app-feedback" role="alert">{{ error }} <button type="button" @click="load">Retry</button></div>
    <div ref="container" class="app-content" :style="{ '--app-height': frameHeight + 'px' }" />
    <div v-if="scriptError" class="app-feedback" role="alert">{{ scriptError }} <button type="button" @click="load">Reload</button></div>
    <div v-else-if="sent && !sending && !deliveryError" class="app-feedback" role="status">Sent · {{ sent }}</div>
  </div>
</template>

<style>
.app-frame { display: flex; flex-direction: column; min-width: 0; }
.app-content { min-width: 0; height: min(var(--app-height), 65dvh); }
.app-canvas .app-content { height: min(380px, 55dvh); }
.app-content:empty { height: 0; }
.app-content iframe { display: block; width: 100%; height: 100%; border: none; }
.chat-app.expanded { display: flex; flex-direction: column; }
.chat-app.expanded > .app-frame, .chat-ui.expanded .app-content { flex: 1; min-height: 0; }
.chat-ui.expanded .ktui-html .app-content { flex: auto; height: min(70dvh, 800px); }
.app-feedback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  overflow-wrap: anywhere;
  font-size: 12px;
}
</style>
