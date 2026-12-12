<script setup>
import { nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { copyCreature, deleteCanvasNode, pasteCreature } from '../api/kt.js'
import { canvasShortcut } from '../stores/canvas.js'
import UiIcon from './UiIcon.vue'

const props = defineProps({ canvas: Object, graph: Object, projectId: String, enabled: Boolean })
const emit = defineEmits(['add', 'pasted', 'removed', 'error'])
const menu = shallowRef(null)
const panel = ref()
const confirmDialog = ref()
const deleting = shallowRef(null)
const clipboard = shallowRef(null)
const busy = ref(false)
const notice = ref('')
let noticeTimer
let pointer

function track(event) {
  if (!props.enabled || menu.value || deleting.value) return
  pointer = { x: event.clientX, y: event.clientY }
}

function position() {
  const bounds = panel.value.parentElement.getBoundingClientRect()
  pointer ??= { x: bounds.left + bounds.width / 3, y: bounds.top + 48 }
  // Keep the title and a draggable part of the card on screen near the lower/right edge.
  const point = {
    x: Math.max(bounds.left, Math.min(pointer.x, bounds.right - 160)),
    y: Math.max(bounds.top, Math.min(pointer.y, bounds.bottom - 76)),
  }
  return props.canvas?.screenToFlowCoordinate(point) || { x: point.x - bounds.left, y: point.y - bounds.top }
}

function close() {
  menu.value = null
}

async function open(event, node = null) {
  if (!props.enabled || busy.value || deleting.value || event.target.closest?.('.chat-ui, input, textarea, select, [contenteditable], a, button')) return
  if (!window.getSelection()?.isCollapsed) return
  event.preventDefault()
  pointer = { x: event.clientX, y: event.clientY }
  menu.value = { node, point: position() }
  await nextTick()
  if (!menu.value) return
  const element = panel.value
  const { right, bottom } = element.parentElement.getBoundingClientRect()
  element.style.left = Math.max(6, Math.min(pointer.x, right - element.offsetWidth - 6)) + 'px'
  element.style.top = Math.max(6, Math.min(pointer.y, bottom - element.offsetHeight - 6)) + 'px'
  element.querySelector('button:enabled')?.focus({ preventScroll: true })
}

function outside(event) {
  if (menu.value && !panel.value.contains(event.target)) close()
}

function add() {
  const { point } = menu.value
  close()
  emit('add', point)
}

async function copy(node) {
  close()
  emit('error', '')
  const pending = copyCreature(props.graph.graph_id, node.info.creature_id)
  clipboard.value = pending
  try {
    await pending
    if (clipboard.value !== pending) return
    clearTimeout(noticeTimer)
    notice.value = `Copied ${node.name}`
    noticeTimer = setTimeout(() => { notice.value = '' }, 1800)
  } catch (error) {
    if (clipboard.value === pending) {
      clipboard.value = null
      emit('error', error.status === 404 && error.message === 'Not Found'
        ? 'Restart the Workbench backend to enable Creature copy and paste.'
        : error.message)
    }
  }
}

async function paste() {
  if (!clipboard.value || !props.projectId || busy.value) return
  const graphId = props.graph?.graph_id
  const projectId = props.projectId
  const point = menu.value?.point || position()
  close()
  notice.value = ''
  busy.value = true
  emit('error', '')
  try {
    // A quick Ctrl+V can arrive before the copy request has returned.
    const { token } = await clipboard.value
    const result = await pasteCreature(token, graphId, projectId)
    if (props.graph?.graph_id !== graphId || props.projectId !== projectId || !props.enabled) return
    props.canvas?.deselect()
    emit('pasted', result, point)
    if (pointer) pointer = { x: pointer.x + 28, y: pointer.y + 28 }
  } catch (error) {
    if (error.status === 410) clipboard.value = null
    emit('error', error.message)
  } finally {
    busy.value = false
  }
}

async function confirmDelete(node) {
  close()
  deleting.value = node
  await nextTick()
  confirmDialog.value?.showModal()
}

async function remove() {
  if (!deleting.value || busy.value) return
  const node = deleting.value
  const graphId = props.graph.graph_id
  const projectId = props.projectId
  const lastCreature = node.kind === 'creature' && props.graph.creatures.length === 1
  busy.value = true
  emit('error', '')
  try {
    await deleteCanvasNode(graphId, node)
    emit('removed', { graphId, projectId, lastCreature, nodeId: node.id })
  } catch (error) {
    emit('error', error.message)
  } finally {
    busy.value = false
    deleting.value = null
  }
}

function keydown(event) {
  if (!props.enabled || busy.value || deleting.value || event.defaultPrevented) return
  if (!menu.value && !event.ctrlKey && !event.metaKey && event.key !== 'Delete') return
  if (document.querySelector('dialog[open], [popover]:popover-open')) return
  if (menu.value) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      close()
      return
    }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault()
      const buttons = [...panel.value.querySelectorAll('button:enabled')]
      const step = event.key === 'ArrowDown' ? 1 : -1
      buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length]?.focus()
      return
    }
  }
  if (event.target.closest?.('.chat-ui, input, textarea, select, [contenteditable], [role="textbox"]') ||
      !window.getSelection()?.isCollapsed) return
  const node = menu.value?.node || props.canvas?.selectedNode
  const action = canvasShortcut(event, node?.kind, Boolean(clipboard.value && props.projectId))
  if (!action) return
  if (action !== 'paste' && event.target.closest?.('.sidebar, .workspace-header')) return
  event.preventDefault()
  if (action === 'copy') void copy(node)
  if (action === 'paste') void paste()
  if (action === 'delete') void confirmDelete(node)
}

watch([() => props.graph?.graph_id, () => props.projectId, () => props.enabled], () => {
  close()
  deleting.value = null
  pointer = null
  notice.value = ''
})

onMounted(() => {
  window.addEventListener('keydown', keydown)
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('wheel', close, true)
  window.addEventListener('blur', close)
  window.addEventListener('resize', close)
})
onUnmounted(() => {
  clearTimeout(noticeTimer)
  window.removeEventListener('keydown', keydown)
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('wheel', close, true)
  window.removeEventListener('blur', close)
  window.removeEventListener('resize', close)
})

defineExpose({ open, track })
</script>

<template>
  <div v-show="menu" ref="panel" class="canvas-menu" role="menu" aria-label="Canvas actions" @contextmenu.prevent>
    <template v-if="menu?.node">
      <button v-if="menu.node.kind === 'creature'" role="menuitem" @click="copy(menu.node)">
        <UiIcon name="copy" />Copy Creature<kbd>Ctrl+C</kbd>
      </button>
      <button class="danger" role="menuitem" @click="confirmDelete(menu.node)">
        <UiIcon name="trash" />Delete {{ menu.node.kind === 'creature' ? 'Creature' : 'Channel' }}<kbd>Del</kbd>
      </button>
    </template>
    <template v-else>
      <button role="menuitem" @click="add"><UiIcon name="plus" />Add Creature</button>
      <button role="menuitem" :disabled="!clipboard || !projectId" @click="paste">
        <UiIcon name="paste" />Paste Creature<kbd>Ctrl+V</kbd>
      </button>
    </template>
  </div>
  <div v-if="notice" class="canvas-notice" role="status"><UiIcon name="check" />{{ notice }}</div>
  <dialog v-if="deleting" ref="confirmDialog" class="dialog" aria-labelledby="delete-title"
    @cancel.prevent="!busy && (deleting = null)">
    <div class="dialog-title"><h2 id="delete-title">Delete {{ deleting.kind === 'creature' ? 'Creature' : 'Channel' }}?</h2></div>
    <p>Remove <strong>{{ deleting.name }}</strong> and its connections from this session?</p>
    <p v-if="deleting.kind === 'creature' && graph.creatures.length === 1">This is the last Creature. Removing it will end the running session.</p>
    <div class="dialog-actions">
      <button autofocus :disabled="busy" @click="deleting = null">Cancel</button>
      <button class="primary" :disabled="busy" @click="remove">Delete</button>
    </div>
  </dialog>
</template>
