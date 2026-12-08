<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { timelineFocus, timelineModel } from '../stores/trajectory.js'

const props = defineProps({
  sections: Array, mode: { type: String, default: 'sequence' }, range: Object, selectedId: String,
  matches: Object, collapsed: Boolean, hasOlder: Boolean, note: { type: String, default: '' },
})
const emit = defineEmits(['select', 'range', 'toggle'])
const track = ref()
const drag = ref(null)
const draft = ref(null)
const hover = ref(null)
const tip = ref(null)
let tipTimer
const DRAG_THRESHOLD = 3
const TIP_DELAY = 500
const LABEL = {
  user: 'User', assistant: 'Assistant', tool: 'Tool', subagent: 'Sub-agent', inbound: 'Inbound',
  context: 'Context', error: 'Error', job: 'Job',
}

const model = computed(() => timelineModel(props.sections, props.mode))
const total = computed(() => model.value ? Math.max(1, model.value.end - model.value.start) : 1)
const left = value => (value - model.value.start) / total.value * 100
const visibleRange = computed(() => draft.value || props.range)
const focused = computed(() => timelineFocus(model.value, visibleRange.value))

function spanStyle(span) {
  const width = left(span.end) - left(span.start)
  return { left: `${left(span.start)}%`, width: `${Math.max(0.4, width)}%`, '--lane': props.collapsed ? 0 : span.lane }
}

function rangeStyle(range) {
  return { left: `${left(range.start)}%`, width: `${Math.max(0.4, left(range.end) - left(range.start))}%` }
}

function isOff(span) {
  if (focused.value && !focused.value.has(span.id)) return true
  return Boolean(props.matches) && !props.matches.has(span.id)
}

function clock(value) {
  return new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function describe(span) {
  const record = props.sections.flatMap(section => section.records).find(row => row.id === span.id)
  const parts = [LABEL[span.kind] || span.kind]
  if (props.mode === 'duration' && record?.startedAt) {
    parts.push(record.endedAt ? `${clock(record.startedAt)} → ${clock(record.endedAt)}` : `started ${clock(record.startedAt)}`)
  }
  if (record?.durationMs != null) parts.push(record.durationMs < 1000 ? `${Math.round(record.durationMs)} ms` : `${(record.durationMs / 1000).toFixed(2)} s`)
  return parts.join(' · ')
}

function fraction(event) {
  const rect = track.value.getBoundingClientRect()
  return Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width)))
}

function point(event) {
  return model.value.start + fraction(event) * total.value
}

function spanOf(event) {
  const id = event.target.closest?.('[data-span]')?.dataset.span
  return id ? model.value.spans.find(span => span.id === id) : null
}

function onDown(event) {
  if (event.button !== 0 || !model.value) return
  drag.value = { x: event.clientX, anchor: point(event), span: spanOf(event), moved: false }
  track.value.setPointerCapture?.(event.pointerId)
}

function onMove(event) {
  if (!model.value) return
  hover.value = { fraction: fraction(event), span: spanOf(event) }
  if (!drag.value) return
  if (Math.abs(event.clientX - drag.value.x) >= DRAG_THRESHOLD) drag.value.moved = true
  if (!drag.value.moved) return
  const current = point(event)
  draft.value = { start: Math.min(drag.value.anchor, current), end: Math.max(drag.value.anchor, current) }
}

function onUp(event) {
  if (!drag.value || !model.value) return
  const { anchor, span, moved } = drag.value
  drag.value = null
  draft.value = null
  if (!moved) {
    if (props.collapsed) emit('toggle')
    else if (span) { emit('range', null); emit('select', span.id) }
    else emit('range', null)
    return
  }
  const current = point(event)
  const range = { start: Math.min(anchor, current), end: Math.max(anchor, current) }
  const minimum = total.value / model.value.spans.length
  if (range.end - range.start < minimum) {
    range.start = Math.max(model.value.start, (range.start + range.end) / 2 - minimum / 2)
    range.end = Math.min(model.value.end, range.start + minimum)
  }
  emit('range', range)
}

function cancel() {
  drag.value = null
  draft.value = null
  hover.value = null
}

function onKey(event) {
  if (event.key !== 'Escape' || !props.range) return
  event.preventDefault()
  emit('range', null)
}

watch(() => hover.value?.span, span => {
  clearTimeout(tipTimer)
  tip.value = null
  if (!span) return
  tipTimer = setTimeout(() => {
    tip.value = { text: describe(span), left: Math.min(92, Math.max(8, left((span.start + span.end) / 2))) }
  }, TIP_DELAY)
})
onBeforeUnmount(() => clearTimeout(tipTimer))
</script>

<template>
  <section class="trajectory-timeline" :class="{ collapsed }" aria-label="Trajectory overview">
    <div class="timeline-plot">
      <div v-if="!collapsed" class="timeline-labels" aria-hidden="true">
        <span>Input</span><span>Model</span><span>Tools</span>
      </div>
      <div
        ref="track" class="timeline-track" tabindex="0" role="group" aria-label="Event timeline"
        @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="cancel" @pointerleave="cancel"
        @dblclick="emit('range', null)" @keydown="onKey"
      >
        <template v-if="model">
          <span v-if="hasOlder" class="timeline-more" aria-hidden="true">…</span>
          <span
            v-for="boundary in model.boundaries" :key="boundary.id" class="timeline-boundary" aria-hidden="true"
            :style="{ left: `${left(boundary.time)}%` }"
          />
          <span
            v-for="span in model.spans" :key="span.id" class="timeline-span" :class="[span.kind, { error: span.error, current: span.id === selectedId, off: isOff(span) }]"
            :data-span="span.id" :style="spanStyle(span)"
          />
          <div v-if="visibleRange" class="timeline-selection" :style="rangeStyle(visibleRange)" aria-hidden="true" />
          <div v-if="tip && !collapsed" class="timeline-tip" role="tooltip" :style="{ left: `${tip.left}%` }">{{ tip.text }}</div>
          <span v-if="note && !collapsed" class="timeline-note">{{ note }}</span>
        </template>
        <span v-else class="timeline-empty">No events to plot.</span>
      </div>
    </div>
  </section>
</template>
