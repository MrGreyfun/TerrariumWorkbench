<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { BaseEdge, ConnectionLineType, getBezierPath, getBoundsofRects, getRectOfNodes, MarkerType, VueFlow, useVueFlow } from '@vue-flow/core'
import Elk from 'elkjs/lib/elk-api.js'
import workerUrl from 'elkjs/lib/elk-worker.min.js?url'
import '@vue-flow/core/dist/style.css'
import CanvasNode from './CanvasNode.vue'
import { request } from '../api/kt.js'
import { channelKey, creatureKey } from '../stores/chat.js'
import { assignChannelColors, connectionType, defaultNodeSize, gridPositions, portPairs } from '../stores/canvas.js'
import { layoutGraph, splinePath } from '../stores/graphLayout.js'

const props = defineProps({
  graph: Object, chat: Object, trajectory: Object, layoutId: String, selectedCreature: String, focused: String,
  activity: String, refresh: Function, settings: Function,
})
const emit = defineEmits(['select', 'focus', 'add', 'context', 'error'])
const storageKey = `terrarium-workbench.canvas.${props.layoutId}`
let saved
try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null') } catch { saved = null }
const positions = ref(saved?.positions || {})
const compact = ref(saved?.compact || {})
const sizes = ref(saved?.sizes || {})
const routes = shallowRef(saved?.routes || {})
const arranging = ref(false)
let engine
let editRevision = 0
const channelNames = () => props.graph.channels.map(channel => channel.name).sort()
const channelColors = ref(assignChannelColors(channelNames(), saved?.channelColors))
const hovered = ref(null)
const selection = ref(null)
const selectedEdge = ref(null)
const dragging = ref('')
const flowId = `canvas-${props.layoutId}`
const canvasElement = ref()
const { fitBounds, getNodes, getViewport, setViewport, updateNodeInternals, screenToFlowCoordinate } = useVueFlow({ id: flowId })
const active = computed(() => hovered.value || selection.value || props.activity)
const links = computed(() => portPairs(props.graph))
const related = computed(() => {
  const ids = new Set()
  if (active.value) ids.add(channelKey(active.value))
  for (const edge of links.value) {
    if (active.value && edge.data.channel === active.value) {
      ids.add(edge.source)
      ids.add(edge.target)
    }
  }
  return ids
})
const pending = ref(null)
const pendingLabel = computed(() => ({
  send: 'Connect to a Channel’s sender port',
  deliver: 'Connect to a Creature’s receive port',
  output: 'Connect to a Creature’s output input',
})[dragging.value])
const selectedLink = computed(() => links.value.find(edge => edge.id === selectedEdge.value))

const entries = computed(() => [
  ...props.graph.creatures.map(info => ({ id: creatureKey(info.creature_id), name: info.name, kind: 'creature', info })),
  ...props.graph.channels.map(info => ({ id: channelKey(info.name), name: info.name, kind: 'channel', info })),
])
const selectedNode = computed(() => {
  if (selectedEdge.value) return null
  const key = selection.value ? channelKey(selection.value) : creatureKey(props.selectedCreature)
  return entries.value.find(entry => entry.id === key)
})
const compactHeight = 92
const layoutNodes = computed(() => entries.value.map(({ id, kind }) => {
  const size = sizes.value[id] || defaultNodeSize(kind)
  const collapsed = compact.value[id] ?? (kind === 'channel')
  return { id, width: size.width, height: collapsed ? compactHeight : size.height }
}))
// Restore a pre-ELK canvas even if only some of its nodes were manually positioned.
const defaultPositions = computed(() => gridPositions(entries.value.map(({ id, kind }) => ({
  id, ...defaultNodeSize(kind), ...(kind === 'channel' ? { height: compactHeight } : {}),
}))))

const nodes = computed(() => entries.value.map(({ id, name, kind, info }) => {
  const position = positions.value[id] || defaultPositions.value[id]
  return {
    id, type: 'chat', position, dragHandle: '.card-title',
    selected: id === creatureKey(props.selectedCreature) || id === channelKey(selection.value),
    data: {
      name, kind, info, graphId: props.graph.graph_id, chat: props.chat.forNode(id), compact: compact.value[id] ?? (kind === 'channel'),
      mode: props.chat.forNode(id).mode, trajectory: props.trajectory.forNode(id),
      setMode: props.chat.setMode, takeReveal: props.chat.takeReveal,
      loadTrajectory: key => props.trajectory.load(key), olderTrajectory: key => props.trajectory.load(key, undefined, true),
      detailTrajectory: (key, recordId) => props.trajectory.loadDetail(key, recordId),
      prompt: props.trajectory.forNode(id).prompt, loadPrompt: key => props.trajectory.loadPrompt(key),
      reveal: props.chat.forNode(id).reveal,
      revealRecord: (key, recordId) => props.chat.revealRecord(key, recordId),
      revealMessage: (key, target) => props.chat.revealMessage(key, target),
      promote: (key, jobId) => props.chat.promote(key, jobId), stopJob: (key, jobId) => props.chat.stopJob(key, jobId),
      runs: props.chat.subagentRuns(id), selectedSubagent: props.chat.forNode(id).selectedSubagent,
      selectSubagent: (key, jobId) => props.chat.selectSubagent(key, jobId),
      subagentView: (key, jobId) => props.chat.subagentView(key, jobId),
      sendToSubagent: (key, jobId, message) => props.chat.sendToSubagent(key, jobId, message),
      subagentTrajectory: (key, jobId, messages, state) => props.trajectory.forSubagent(key, jobId, messages, state),
      size: sizes.value[id] || defaultNodeSize(kind), position, compactHeight,
      color: kind === 'channel' ? channelColors.value[name] : undefined,
      highlighted: kind === 'channel' && active.value === name,
      dim: Boolean(active.value) && !related.value.has(id),
      connected: props.chat.connection.chat, visible: !props.focused,
      focus: key => emit('focus', key), send: props.chat.send, older: key => props.chat.loadHistory(key, undefined, true),
      changeMessageQueue: props.chat.changeMessageQueue,
      interrupt: props.chat.interrupt, inventory: props.chat.loadInventory, detail: props.chat.loadDetail,
      commandReply: props.chat.respondCommand,
      replyPrompt: (key, eventId, actionId, values) => props.chat.replyToPrompt(key, eventId, actionId, values),
      toggle: toggleNode, settings: props.settings, resize: applyResize, resizeEnd: persist, zoom: () => getViewport().zoom,
    },
  }
}))

const edges = computed(() => links.value.map(edge => {
  const channel = edge.data.channel
  const highlighted = active.value && channel === active.value
  const color = channel ? channelColors.value[channel] : '#5f6c7a'
  return {
    ...edge,
    type: 'cable',
    data: { ...edge.data, route: routes.value[edge.id] },
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
    style: { stroke: color, strokeWidth: highlighted || edge.id === selectedEdge.value ? 3.4 : 2.2,
      strokeDasharray: channel ? undefined : '7 5',
      opacity: active.value && !highlighted ? .22 : 1 },
    interactionWidth: 16,
  }
}))

function persist() {
  const viewport = getViewport()
  localStorage.setItem(storageKey, JSON.stringify({
    positions: positions.value, compact: compact.value, sizes: sizes.value, channelColors: channelColors.value, routes: routes.value, viewport,
  }))
}

watch(() => JSON.stringify(channelNames()), serialized => {
  channelColors.value = assignChannelColors(JSON.parse(serialized), channelColors.value)
  persist()
})

function savePosition(id, point) {
  editRevision++
  positions.value[id] = { ...point }
  persist()
}

async function toggleNode(id) {
  editRevision++
  compact.value[id] = !nodes.value.find(node => node.id === id).data.compact
  persist()
  await nextTick()
  updateNodeInternals([id])
}

function fitCanvas() {
  if (!getNodes.value.length || !canvasElement.value) return
  let bounds = getRectOfNodes(getNodes.value)
  for (const path of canvasElement.value.querySelectorAll('.vue-flow__edge-path')) {
    bounds = getBoundsofRects(bounds, path.getBBox())
  }
  return fitBounds(bounds, { padding: .12 })
}

async function arrange() {
  if (arranging.value) return
  arranging.value = true
  const revision = editRevision
  const topology = () => JSON.stringify([layoutNodes.value, links.value.map(edge => [edge.id, edge.target])])
  const original = topology()
  try {
    engine ??= new Elk({ workerUrl })
    const result = await layoutGraph(engine, layoutNodes.value, links.value)
    if (revision !== editRevision || original !== topology()) return
    positions.value = result.positions
    routes.value = result.routes
    await nextTick()
    await fitCanvas()
    if (revision === editRevision) persist()
  } catch (error) {
    if (revision === editRevision) emit('error', `Auto layout failed: ${error.message || error}`)
  } finally {
    arranging.value = false
  }
}

function openCanvas() {
  // The first Creature on a draft can receive its explicit drop position before pane-ready.
  if (editRevision) return
  if (saved?.viewport) return setViewport(saved.viewport)
  if (Object.keys(positions.value).length) return fitCanvas()
  return arrange()
}

onBeforeUnmount(() => {
  editRevision++
  engine?.terminateWorker()
})

function applyResize(id, { x, y, width, height }) {
  editRevision++
  sizes.value[id] = { width, height }
  positions.value[id] = { x, y }
  void nextTick(() => updateNodeInternals([id]))
}

function deselect() {
  selectedEdge.value = null
  selection.value = null
  emit('select', null)
}

function forgetNode(id) {
  deselect()
  hovered.value = null
  editRevision++
  delete positions.value[id]
  delete compact.value[id]
  delete sizes.value[id]
  persist()
}

function nodeClick({ node }) {
  selectedEdge.value = null
  selection.value = node.data.kind === 'channel' ? node.data.name : null
  emit('select', node.data.kind === 'creature' ? node.data.info.creature_id : null)
}

function edgeClick({ edge }) {
  emit('select', null)
  selectedEdge.value = edge.id
  selection.value = edge.data.channel || null
}

const encode = encodeURIComponent
async function changeConnection(edge, method) {
  const graphId = encode(props.graph.graph_id)
  const { creature, channel, direction, output } = edge.data
  if (output) {
    const path = `/api/sessions/wiring/${graphId}/creatures/${encode(output.from)}/outputs`
    await request(method === 'DELETE' ? `${path}/${encode(output.edge_id)}` : path, {
      method, body: method === 'POST' ? { to: output.to_creature_id } : undefined,
    })
  } else {
    await request(`/api/sessions/topology/${graphId}/creatures/${encode(creature)}/wire`, {
      method, body: { channel, direction },
    })
  }
}

async function connect(connection) {
  const type = connectionType(connection)
  if (!type || pending.value) return
  const { source, target } = connection
  const data = type === 'output'
    ? { output: { from: source.slice(9), to_creature_id: target.slice(9) } }
    : { creature: (type === 'send' ? source : target).slice(9),
        channel: (type === 'send' ? target : source).slice(8), direction: type }
  pending.value = { data, method: 'POST' }
  await submitCable()
}

async function submitCable() {
  if (!pending.value) return
  try {
    await changeConnection(pending.value, pending.value.method)
    pending.value = null
    await props.refresh()
  } catch (failure) {
    pending.value = null
    emit('error', failure.message)
  }
}

async function disconnect() {
  if (!selectedLink.value || pending.value) return
  pending.value = { ...selectedLink.value, method: 'DELETE' }
  await submitCable()
  selectedEdge.value = null
}

function contextMenu(event, node) {
  if (node) nodeClick({ node })
  else deselect()
  emit('context', event, node && entries.value.find(entry => entry.id === node.id))
}

defineExpose({ savePosition, deselect, forgetNode, selectedNode, screenToFlowCoordinate })
</script>

<template>
  <section ref="canvasElement" class="graph-canvas" aria-label="Terrarium canvas">
    <VueFlow
      :id="flowId" :nodes="nodes" :edges="edges"
      :default-viewport="saved?.viewport || { x: 0, y: 0, zoom: 1 }"
      :connection-line-type="ConnectionLineType.Bezier" :connection-line-style="{ stroke: 'var(--accent)', strokeWidth: 2.4 }"
      :is-valid-connection="connection => Boolean(connectionType(connection))" :connect-on-click="false"
      :pan-on-drag="[0, 1, 2]" pan-activation-key-code="Space" :delete-key-code="null"
      :min-zoom=".25" :max-zoom="1.8" :zoom-on-double-click="false"
      @pane-click="deselect" @node-click="nodeClick" @edge-click="edgeClick"
      @pane-context-menu="contextMenu($event)" @node-context-menu="({ event, node }) => contextMenu(event, node)"
      @pane-ready="openCanvas" @node-drag-start="editRevision++; nodeClick($event)"
      @node-drag-stop="({ node }) => savePosition(node.id, node.position)"
      @viewport-change-end="persist"
      @connect-start="({ handleId }) => dragging = handleId"
      @connect-end="dragging = ''" @connect="connect"
      @node-mouse-enter="({ node }) => hovered = node.data.kind === 'channel' ? node.data.name : null"
      @node-mouse-leave="hovered = null"
      @edge-mouse-enter="({ edge }) => hovered = edge.data.channel || null"
      @edge-mouse-leave="hovered = null"
      @dblclick="event => event.target.classList?.contains('vue-flow__pane') && emit('add', screenToFlowCoordinate({ x: event.clientX, y: event.clientY }))"
    >
      <template #node-chat="node"><CanvasNode v-bind="node" /></template>
      <template #edge-cable="edge">
        <BaseEdge :id="edge.id" :path="splinePath(edge.data.route, edge) || getBezierPath(edge)[0]"
          :style="edge.style" :marker-end="edge.markerEnd" :interaction-width="edge.interactionWidth" />
      </template>
    </VueFlow>
    <div class="canvas-controls">
      <button @click="fitCanvas">Fit canvas</button>
      <button :disabled="arranging" @click="arrange">{{ arranging ? 'Arranging…' : 'Auto layout' }}</button>
      <button v-if="selectedLink" @click="disconnect">Disconnect</button>
    </div>
    <div v-if="pendingLabel" class="connection-help" role="status">{{ pendingLabel }}</div>
  </section>
</template>
