<script setup>
import { Handle, Position } from '@vue-flow/core'
import { computed } from 'vue'
import NodeChat from './NodeChat.vue'
import SubagentSelector from './SubagentSelector.vue'
import TrajectoryView from './TrajectoryView.vue'
import UiIcon from './UiIcon.vue'
import { resizeNode } from '../stores/canvas.js'
import { portHeight } from '../stores/graphLayout.js'
import { toolAction, toolStatus } from '../stores/toolTranscript.js'
import { isWaitingPrompt } from '../stores/chatWidgets.js'

const props = defineProps({ id: String, data: Object })
const handles = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']
const noop = async () => false
// A selected sub-agent run replaces the chat and the trajectory with its own; the footer keeps the parent's jobs.
const runs = computed(() => props.data.runs || [])
const subagent = computed(() => props.data.kind === 'creature' ? props.data.selectedSubagent || null : null)
const view = computed(() => subagent.value ? props.data.subagentView(props.id, subagent.value) : props.data.chat)
const waiting = computed(() => props.data.chat.messages.some(isWaitingPrompt))
const trajectoryState = computed(() => {
  if (!subagent.value) return props.data.trajectory
  const run = runs.value.find(item => item.jobId === subagent.value)
  return props.data.subagentTrajectory(props.id, subagent.value, view.value.raw, run?.state)
})
const summary = computed(() => {
  const row = props.data.chat.messages.at(-1)
  if (row?.role === 'tool') return `${toolAction(row.by)} · ${toolStatus[row.state]}`
  return row?.content || 'No messages yet'
})
let resizing

// A collapsed card opens straight into the trajectory it was asked for.
function toggleTrajectory() {
  if (props.data.compact) props.data.toggle(props.id)
  props.data.setMode(props.id, props.data.mode === 'trajectory' ? 'chat' : 'trajectory')
}

function beginResize(event, direction) {
  if (event.button !== 0 || resizing) return
  event.currentTarget.setPointerCapture(event.pointerId)
  resizing = {
    direction, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
    zoom: props.data.zoom(), start: { ...props.data.position, ...props.data.size },
  }
}

function moveResize(event) {
  if (resizing?.pointerId !== event.pointerId) return
  const { direction, zoom, clientX, clientY, start } = resizing
  props.data.resize(props.id, resizeNode(
    start, direction, (event.clientX - clientX) / zoom, (event.clientY - clientY) / zoom, props.data.kind,
  ))
}

function finishResize(event) {
  if (resizing?.pointerId !== event.pointerId) return
  resizing = null
  props.data.resizeEnd()
}
</script>

<template>
  <article
    class="canvas-card" :class="[data.kind, { compact: data.compact, dim: data.dim, highlighted: data.highlighted }]"
    :style="{ width: data.size.width + 'px', height: (data.compact ? data.compactHeight : data.size.height) + 'px', '--channel-color': data.color }"
  >
    <Handle
      v-if="data.kind === 'creature'" id="listen" type="target" :position="Position.Left"
      class="channel-port" :style="{ top: portHeight.listen + 'px' }" title="Receive messages from a Channel" aria-label="Receive from Channel"
    />
    <Handle
      v-if="data.kind === 'creature'" id="input" type="target" :position="Position.Left"
      class="output-port" :style="{ top: portHeight.input + 'px' }" title="Receive another Creature’s output" aria-label="Receive Creature output"
    />
    <Handle
      v-if="data.kind === 'creature'" id="send" type="source" :position="Position.Right"
      class="channel-port" :style="{ top: portHeight.send + 'px' }" title="Send to a Channel" aria-label="Send to Channel"
    />
    <Handle
      v-if="data.kind === 'creature'" id="output" type="source" :position="Position.Right"
      class="output-port" :style="{ top: portHeight.output + 'px' }" title="Hand off completed output to a Creature" aria-label="Hand off output"
    />
    <Handle
      v-if="data.kind === 'channel'" id="publish" type="target" :position="Position.Left"
      class="channel-port" :style="{ top: portHeight.publish + 'px' }" title="Connect a sender" aria-label="Channel sender"
    />
    <Handle
      v-if="data.kind === 'channel'" id="deliver" type="source" :position="Position.Right"
      class="channel-port" :style="{ top: portHeight.deliver + 'px' }" title="Connect a listener" aria-label="Channel listener"
    />
    <header class="card-title">
      <span class="card-symbol" aria-hidden="true">{{ data.kind === 'channel' ? '#' : '◇' }}</span>
      <div class="card-name">
        <strong :title="data.name">{{ data.name }}</strong>
        <span v-if="data.kind === 'channel'">{{ data.info.type }} channel</span>
        <span v-else :class="{ 'failed-label': data.chat.failed && !data.chat.processing }">
          {{ data.info.is_privileged ? 'Root · ' : '' }}{{ waiting ? 'Waiting for input' : data.chat.processing ? 'Working' : data.chat.failed ? 'Failed' : data.info.running ? 'Idle' : 'Stopped' }}
        </span>
      </div>
      <button class="nodrag icon-button" :aria-label="data.compact ? 'Expand chat' : 'Collapse chat'" :aria-expanded="!data.compact" @click.stop="data.toggle(id)"><UiIcon :name="data.compact ? 'plus' : 'minus'" /></button>
      <button
        v-if="data.kind === 'creature'" class="nodrag icon-button" :class="{ active: data.mode === 'trajectory' }"
        :aria-label="`Trajectory of ${data.name}`" :aria-pressed="data.mode === 'trajectory'" title="Trajectory"
        @click.stop="toggleTrajectory"
      ><UiIcon name="trajectory" /></button>
      <button class="nodrag icon-button" :aria-label="`Focus chat with ${data.name}`" title="Focus chat" @click.stop="data.focus(id)"><UiIcon name="expand" /></button>
      <button v-if="data.settings && data.kind === 'creature'" class="nodrag icon-button" :aria-label="`Configure ${data.name}`" title="Node settings" @click.stop="data.settings(id)"><UiIcon name="gear" /></button>
    </header>
    <div v-if="data.compact" class="compact-summary">
      <span v-if="data.chat.unread">{{ data.chat.unread }} unread</span>
      <span>{{ summary }}</span>
    </div>
    <TrajectoryView
      v-else-if="data.mode === 'trajectory'" :key="subagent || 'main'" :state="trajectoryState" :name="view.name || data.name" :visible="data.visible"
      :load="subagent ? noop : () => data.loadTrajectory(id)" :older="subagent ? noop : () => data.olderTrajectory(id)"
      :detail="subagent ? undefined : recordId => data.detailTrajectory(id, recordId)"
      :reveal="data.reveal" :locate="subagent ? undefined : target => data.revealMessage(id, target)"
      :take-reveal="nonce => data.takeReveal(id, 'trajectory', nonce)"
      :prompt="subagent ? undefined : data.prompt" :load-prompt="subagent ? undefined : () => data.loadPrompt(id)"
    />
    <NodeChat
      v-else :key="subagent || 'main'" :chat="view" :parent="data.chat" :read-only="Boolean(subagent) && !view.canReceive"
      :name="subagent ? view.name : data.name" :channel="data.kind === 'channel'"
      :visible="data.visible" :connected="data.connected" :model="subagent ? undefined : data.info" :graph-id="subagent ? undefined : data.graphId"
      :send="(message, images) => subagent ? data.sendToSubagent(id, subagent, message) : data.send(id, message, images)"
      :queue-action="subagent || data.kind === 'channel' ? undefined : (messageId, action, text) => data.changeMessageQueue(id, messageId, action, text)"
      :interrupt="subagent ? undefined : () => data.interrupt(id)"
      :reveal="subagent ? null : data.reveal" :promote="jobId => data.promote(id, jobId)" :stop-job="jobId => data.stopJob(id, jobId)"
      :take-reveal="nonce => data.takeReveal(id, 'chat', nonce)"
      :show-in-trajectory="recordId => data.revealRecord(id, recordId)"
      :older="subagent ? noop : () => data.older(id)" :inventory="subagent ? undefined : () => data.inventory(id)"
      :detail="subagent ? undefined : message => data.detail(id, message)"
      :command-reply="subagent ? undefined : (message, confirmed) => data.commandReply(id, message, confirmed)"
      :reply-prompt="subagent ? undefined : (eventId, actionId, values) => data.replyPrompt(id, eventId, actionId, values)"
    />
    <SubagentSelector
      v-if="!data.compact && data.kind === 'creature' && runs.length" :runs="runs" :selected="subagent" :name="data.name"
      @select="jobId => data.selectSubagent(id, jobId)"
    />
    <div
      v-for="direction in data.compact ? ['e', 'w'] : handles" :key="direction"
      class="node-resize nodrag nopan" :class="'resize-' + direction" aria-hidden="true"
      @pointerdown.stop.prevent="beginResize($event, direction)" @mousedown.stop
      @pointermove.stop="moveResize" @pointerup.stop="finishResize" @lostpointercapture="finishResize"
      @pointercancel.stop="finishResize" @click.stop
    />
  </article>
</template>
