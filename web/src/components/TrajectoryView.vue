<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import TrajectoryInspector from './TrajectoryInspector.vue'
import TrajectoryTimeline from './TrajectoryTimeline.vue'
import UiIcon from './UiIcon.vue'
import { projectTrajectory, searchText, timelineFocus, timelineModel } from '../stores/trajectory.js'

const props = defineProps({
  state: Object, name: String, focused: Boolean, visible: { type: Boolean, default: true },
  load: Function, older: Function, detail: Function, reveal: Object, takeReveal: Function, locate: Function,
  prompt: Object, loadPrompt: Function,
})
const list = ref()
const body = ref()
const stick = ref(true)
const selected = ref(null)
const query = ref('')
const duration = ref(false)
const range = ref(null)
const foldedTurns = ref(new Set())
const foldedCalls = ref(new Set())
let locating = null
const inspectorWidth = ref(null)
const OVERVIEW_KEY = 'terrarium-workbench.trajectory.overview'
const NEAR_TOP = 160
const OLDER_PAGES = 25
const TAG = {
  user: 'User', assistant: 'Assistant', tool: 'Tool', subagent: 'Sub-agent', inbound: 'Inbound',
  context: 'Context', error: 'Error', job: 'Job',
}
const CONTEXT_NOTE = {
  cleared: 'No longer in the model context: cleared',
  compacted: 'No longer in the model context: replaced by a summary',
  unknown: 'Not known whether this is still in the model context',
}

function storedOverview() {
  try { return localStorage.getItem(OVERVIEW_KEY) } catch { return null }
}
const collapsed = ref(storedOverview() ? storedOverview() === 'collapsed' : window.innerHeight < 520)

const projection = computed(() => projectTrajectory(props.state.events))
const sections = computed(() => projection.value.sections)
// A message snapshot carries no event timing, so its overview stays in record order and shows no durations.
const timed = computed(() => !props.state.snapshot)
const model = computed(() => timelineModel(sections.value, duration.value && timed.value ? 'duration' : 'sequence'))
const focusIds = computed(() => timelineFocus(model.value, range.value))
const matchIds = computed(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return null
  return new Set(projection.value.records
    .filter(record => terms.every(term => searchText(record).includes(term)))
    .map(record => record.id))
})
const foldableTurns = computed(() => sections.value
  .filter(section => section.turn !== null && section.records.length > 1)
  .map(section => section.id))
const foldableCalls = computed(() => sections.value.flatMap(section => {
  const counts = new Map()
  for (const record of section.records) if (record.call != null) counts.set(record.call, (counts.get(record.call) || 0) + 1)
  return [...counts].filter(([, count]) => count > 1).map(([call]) => `${section.id}:${call}`)
}))
const allTurnsFolded = computed(() => foldableTurns.value.length > 0 && foldableTurns.value.every(id => foldedTurns.value.has(id)))
const allCallsFolded = computed(() => foldableCalls.value.length > 0 && foldableCalls.value.every(id => foldedCalls.value.has(id)))

function summarize(records) {
  const calls = new Set(records.filter(record => record.call != null).map(record => record.call)).size
  const tools = records.filter(record => record.kind === 'tool' || record.kind === 'subagent').length
  const parts = [
    calls ? `${calls} ${calls === 1 ? 'call' : 'calls'}` : '',
    tools ? `${tools} tool ${tools === 1 ? 'call' : 'calls'}` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : `${records.length} records`
}

// Ledger rows: turn heads, call headers, records, and the summary rows that stand in for folded ones.
const rows = computed(() => {
  // The system prompt is not an event: it is pinned above the turns whenever it is known.
  const result = props.prompt ? [{ type: 'prompt', id: 'prompt' }] : []
  const filtering = Boolean(focusIds.value || matchIds.value)
  for (const section of sections.value) {
    let list = section.records
    if (focusIds.value) list = list.filter(record => focusIds.value.has(record.id))
    if (matchIds.value) list = list.filter(record => matchIds.value.has(record.id))
    if (!list.length) continue
    result.push({ type: 'head', id: `head:${section.id}`, section })
    if (!filtering && foldedTurns.value.has(section.id) && list.length > 1) {
      result.push({ type: 'record', id: list[0].id, record: list[0], section })
      result.push({ type: 'summary', id: `fold:${section.id}`, text: summarize(list.slice(1)), expand: () => toggleTurn(section.id) })
      continue
    }
    const groups = []
    for (const record of list) {
      const last = groups.at(-1)
      if (record.call != null && last && last.call === record.call) last.records.push(record)
      else groups.push({ call: record.call, records: [record] })
    }
    for (const group of groups) {
      const key = `${section.id}:${group.call}`
      if (group.call != null) result.push({ type: 'call', id: `call|${section.id}|${group.call}`, call: section.calls[group.call - 1], key })
      const fold = !filtering && group.call != null && foldedCalls.value.has(key) && group.records.length > 1
      for (const record of fold ? group.records.slice(0, 1) : group.records) result.push({ type: 'record', id: record.id, record, section })
      if (fold) result.push({ type: 'summary', id: `fold:${key}`, text: summarize(group.records.slice(1)), expand: () => toggleCall(key) })
    }
  }
  return result
})

const promptAt = ref(0)
watch(() => props.prompt, value => { if (value) promptAt.value = Date.now() }, { immediate: true })
const promptLength = computed(() => props.prompt?.text?.length ?? 0)

const selectedRecord = computed(() => {
  if (!selected.value) return null
  if (selected.value === 'prompt') {
    return props.prompt ? {
      id: 'prompt', kind: 'prompt', title: 'System prompt', state: 'done', context: 'in', text: 'System prompt',
      startedAt: null, endedAt: null, durationMs: null, detail: { ...props.prompt, fetchedAt: promptAt.value },
    } : null
  }
  const record = projection.value.records.find(row => row.id === selected.value)
  if (record) return record
  if (!selected.value.startsWith('call|')) return null
  const [, sectionId, index] = selected.value.split('|')
  const call = sections.value.find(section => section.id === sectionId)?.calls[Number(index) - 1]
  if (!call) return null
  return {
    id: selected.value, kind: 'call', sectionId, call: call.index, title: `Call ${call.index}`,
    state: call.endedAt == null ? 'running' : 'done', context: 'in', text: '',
    startedAt: call.startedAt, endedAt: call.endedAt,
    durationMs: call.endedAt != null ? call.endedAt - call.startedAt : null,
    usage: call.usage, detail: { usage: call.usage, cache: call.cache },
  }
})
const selectedSection = computed(() => {
  if (selected.value.startsWith('call|')) return sections.value.find(section => section.id === selected.value.split('|')[1]) || null
  return sections.value.find(section => section.id === selectedRecord.value?.sectionId) || null
})
const selectedCall = computed(() => {
  const record = selectedRecord.value
  if (!record || record.kind === 'call') return null
  return record.call != null ? selectedSection.value?.calls[record.call - 1] || null : null
})

function durationLabel(milliseconds) {
  if (milliseconds == null || !timed.value) return '—'
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`
  return `${(milliseconds / 1000).toFixed(milliseconds < 10000 ? 2 : 1)} s`
}

function callLabel(call) {
  if (!call) return ''
  const usage = call.usage ? `${call.usage.prompt?.toLocaleString() ?? '—'} in · ${call.usage.completion?.toLocaleString() ?? '—'} out` : ''
  return [`Call ${call.index}`, usage].filter(Boolean).join(' · ')
}

function toggleTurn(id) {
  const next = new Set(foldedTurns.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  foldedTurns.value = next
}

function toggleCall(key) {
  const next = new Set(foldedCalls.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  foldedCalls.value = next
}

function toggleAllTurns() {
  foldedTurns.value = new Set(allTurnsFolded.value ? [] : foldableTurns.value)
}

function toggleAllCalls() {
  foldedCalls.value = new Set(allCallsFolded.value ? [] : foldableCalls.value)
}

function toggleOverview() {
  collapsed.value = !collapsed.value
  try { localStorage.setItem(OVERVIEW_KEY, collapsed.value ? 'collapsed' : 'expanded') } catch { /* storage unavailable */ }
}

function toggleDuration() {
  duration.value = !duration.value
  range.value = null
}

function select(id) {
  selected.value = id
  if (focusIds.value && id !== 'prompt' && !id.startsWith('call|') && !focusIds.value.has(id)) range.value = null
}

async function selectFromTimeline(id) {
  select(id)
  await nextTick()
  list.value?.querySelector(`[data-record="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' })
}

// Chat asks for a record: page back until it is loaded, unfold and unfilter what hides it, then select it.
async function revealRecord(target) {
  locating = target
  const id = target.record
  const active = () => locating === target && props.visible && list.value
  try {
    let record = projection.value.records.find(row => row.id === id)
    for (let page = 0; active() && !record && page < OLDER_PAGES && props.state.history?.has_older; page++) {
      if (!(await props.older())) break
      record = projection.value.records.find(row => row.id === id)
    }
    if (!active() || !record) return
    const callKey = `${record.sectionId}:${record.call}`
    if (foldedTurns.value.has(record.sectionId) || foldedCalls.value.has(callKey)) {
      const turns = new Set(foldedTurns.value)
      const calls = new Set(foldedCalls.value)
      turns.delete(record.sectionId)
      calls.delete(callKey)
      foldedTurns.value = turns
      foldedCalls.value = calls
    }
    if (focusIds.value && !focusIds.value.has(id)) range.value = null
    if (matchIds.value && !matchIds.value.has(id)) query.value = ''
    stick.value = false
    selected.value = id
    await nextTick()
    if (active()) list.value.querySelector(`[data-record="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' })
  } finally {
    if (locating === target) locating = null
  }
}

function revealPending() {
  if (!props.visible || !list.value || props.state.loading || props.reveal?.mode !== 'trajectory') return false
  const target = props.takeReveal?.(props.reveal.nonce)
  if (target) void revealRecord(target)
  return Boolean(target)
}

function onRowDoubleClick(record, section) {
  if (section.turn !== null && section.records[0] === record && section.records.length > 1) toggleTurn(section.id)
  else if (record.kind === 'assistant' && record.call != null && foldableCalls.value.includes(`${section.id}:${record.call}`)) toggleCall(`${section.id}:${record.call}`)
}

function onLedgerKey(event) {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
  const options = [...list.value.querySelectorAll('[role="option"]')]
  const index = options.indexOf(document.activeElement)
  if (index === -1) return
  event.preventDefault()
  options[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

function nearTop() {
  return list.value && list.value.scrollTop < Math.min(NEAR_TOP, list.value.clientHeight / 3)
}

function saveScroll() {
  stick.value = list.value.scrollHeight - list.value.clientHeight - list.value.scrollTop < 35
}

function scrollToEnd() {
  if (!props.visible || !list.value) return
  list.value.scrollTop = list.value.scrollHeight
  saveScroll()
}

// Earlier history arrives as the reader approaches the top, keeping the line they were reading in place.
async function loadOlder() {
  if (locating || props.state.older || !props.visible || !list.value?.clientHeight || !props.state.history?.has_older) return false
  const height = list.value.scrollHeight
  const scroll = list.value.scrollTop
  if (!(await props.older())) return false
  await nextTick()
  if (!list.value || locating) return false
  if (stick.value) scrollToEnd()
  else list.value.scrollTop = scroll + list.value.scrollHeight - height
  return true
}

// A short ledger cannot scroll, so it keeps loading until it fills or the history runs out.
async function loadToTop() {
  for (let page = 0; page < OLDER_PAGES && nearTop() && props.state.history?.has_older; page++) {
    if (!(await loadOlder())) break
  }
}

function onScroll() {
  if (!props.visible || !list.value) return
  saveScroll()
  if (nearTop()) void loadToTop()
}

// A failed first page is loaded again; a failed earlier page is retried where the reader stands.
function retry() {
  if (props.state.loaded) void loadOlder()
  else void props.load()
}

async function open() {
  if (!props.visible || props.state.loaded || props.state.loading) return
  await props.load()
  await nextTick()
}

function clampWidth(width) {
  return Math.round(Math.min(Math.max(width, 320), Math.min(720, body.value.clientWidth - 280)))
}

let resizeDrag = null
function startResize(event) {
  if (event.button !== 0 || !body.value) return
  resizeDrag = { x: event.clientX, width: body.value.lastElementChild.getBoundingClientRect().width }
  event.currentTarget.setPointerCapture(event.pointerId)
  event.preventDefault()
}

function moveResize(event) {
  if (resizeDrag && body.value) inspectorWidth.value = clampWidth(resizeDrag.width + resizeDrag.x - event.clientX)
}

function resizeKey(event) {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || !body.value) return
  event.preventDefault()
  inspectorWidth.value = clampWidth(body.value.lastElementChild.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 16 : -16))
}

// Escape peels one layer at a time: the details panel, then the timeline selection.
function onKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || !props.visible || document.querySelector('dialog[open]')) return
  if (selected.value) { selected.value = null; event.preventDefault() }
  else if (range.value) { range.value = null; event.preventDefault() }
}

function ensurePrompt() {
  if (props.loadPrompt && !props.prompt) void props.loadPrompt()
}

async function openView() {
  if (!props.visible || !list.value) return
  const requested = props.reveal?.mode === 'trajectory'
  ensurePrompt()
  await open()
  if (props.visible && !revealPending() && !requested && !locating) {
    scrollToEnd()
    await loadToTop()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  nextTick(openView)
})
onBeforeUnmount(() => {
  locating = null
  window.removeEventListener('keydown', onKeydown, true)
})
watch(() => props.visible, visible => {
  if (visible) nextTick(openView)
})
watch([() => props.reveal?.nonce, () => props.state.loading], () => nextTick(revealPending))
watch(() => props.state.events.length, async () => {
  await nextTick()
  if (props.visible && stick.value && !locating && !props.reveal) scrollToEnd()
})
</script>

<template>
  <div class="trajectory nodrag nopan nowheel" :class="{ 'focus-trajectory': focused }">
    <div class="trajectory-toolbar" role="toolbar" aria-label="Trajectory toolbar">
      <button type="button" :aria-pressed="duration && timed" :disabled="!timed" :title="timed ? 'Use recorded durations' : 'No event timing was recorded for this conversation'" @click="toggleDuration"><UiIcon name="job" />Duration</button>
      <button type="button" :aria-pressed="allTurnsFolded" :title="allTurnsFolded ? 'Expand all turns' : 'Collapse all turns'" @click="toggleAllTurns">Turns</button>
      <button type="button" :aria-pressed="allCallsFolded" :title="allCallsFolded ? 'Expand all calls' : 'Collapse all calls'" @click="toggleAllCalls">Calls</button>
      <span class="trajectory-spacer" />
      <button type="button" :aria-pressed="!collapsed" title="Show or hide the overview" @click="toggleOverview">Overview</button>
      <label class="trajectory-search">
        <UiIcon name="search" />
        <input v-model="query" type="search" aria-label="Search trajectory" placeholder="Search" />
      </label>
    </div>
    <TrajectoryTimeline
      :sections="sections" :mode="duration && timed ? 'duration' : 'sequence'" :range="range" :selected-id="selected"
      :matches="matchIds" :collapsed="collapsed" :has-older="Boolean(state.history?.has_older)"
      :note="timed ? '' : 'No event timing was recorded for this conversation'"
      @select="selectFromTimeline" @range="range = $event" @toggle="toggleOverview"
    />
    <div ref="body" class="trajectory-body">
      <div ref="list" class="trajectory-ledger" :class="{ 'has-prompt': Boolean(prompt) }" role="log" :aria-label="`${name} trajectory`" tabindex="0" @scroll="onScroll" @keydown="onLedgerKey">
        <p v-if="state.loading && !state.loaded" class="trajectory-note" role="status">Loading trajectory…</p>
        <p v-else-if="state.error" class="trajectory-note trajectory-error" role="alert">
          {{ state.error }}
          <button type="button" @click="retry">Retry</button>
        </p>
        <p v-else-if="!projection.records.length" class="trajectory-note">No events recorded yet.</p>
        <p v-else-if="!rows.length" class="trajectory-note">No records match the current filter.</p>
        <template v-for="row in rows" :key="row.id">
          <div
            v-if="row.type === 'prompt'" class="trajectory-row prompt" role="option" tabindex="0"
            :aria-selected="selected === 'prompt'" :class="{ selected: selected === 'prompt' }" data-record="prompt"
            @click="select('prompt')" @keydown.enter.prevent="select('prompt')" @keydown.space.prevent="select('prompt')"
          >
            <span class="trajectory-tag prompt">
              <UiIcon name="prompt" />
              <span class="trajectory-tag-label">System</span>
            </span>
            <span class="trajectory-text">
              <span class="trajectory-summary">System prompt</span>
              <span class="trajectory-result">current · {{ promptLength.toLocaleString() }} chars</span>
            </span>
            <span class="trajectory-time">—</span>
          </div>
          <div v-else-if="row.type === 'head'" class="trajectory-turn-head">
            <strong>{{ row.section.turn === null ? 'Between turns' : `Turn ${row.section.index}` }}</strong>
            <span v-if="row.section.usage">{{ row.section.usage.total?.toLocaleString() }} tok</span>
          </div>
          <button
            v-else-if="row.type === 'call'" type="button" class="trajectory-call" :class="{ selected: selected === row.id }"
            :aria-pressed="selected === row.id" @click="select(row.id)"
          >{{ callLabel(row.call) }}</button>
          <div
            v-else-if="row.type === 'summary'" class="trajectory-summary-row" role="button" tabindex="0"
            @click="row.expand" @keydown.enter.prevent="row.expand" @keydown.space.prevent="row.expand"
          >… {{ row.text }}</div>
          <div
            v-else class="trajectory-row" role="option" tabindex="0" :aria-selected="selected === row.record.id"
            :class="[row.record.kind, `state-${row.record.state}`, `context-${row.record.context}`, { selected: selected === row.record.id }]"
            :data-record="row.record.id" :title="CONTEXT_NOTE[row.record.context]"
            @click="select(row.record.id)" @dblclick="onRowDoubleClick(row.record, row.section)"
            @keydown.enter.prevent="select(row.record.id)" @keydown.space.prevent="select(row.record.id)"
          >
            <span class="trajectory-tag" :class="row.record.kind">
              <UiIcon :name="row.record.kind" />
              <span class="trajectory-tag-label">{{ TAG[row.record.kind] }}</span>
            </span>
            <span class="trajectory-text">
              <span class="trajectory-summary">{{ row.record.text || '—' }}</span>
              <span v-if="row.record.result" class="trajectory-result" :class="{ failed: row.record.state === 'failed' }">→ {{ row.record.result }}</span>
            </span>
            <span class="trajectory-time">{{ durationLabel(row.record.durationMs) }}</span>
          </div>
        </template>
        <p v-if="state.older" class="trajectory-note" role="status">Loading earlier history…</p>
      </div>
      <div
        v-if="selectedRecord" class="inspector-resize" role="separator" aria-orientation="vertical" aria-label="Resize details" tabindex="0"
        @pointerdown="startResize" @pointermove="moveResize" @pointerup="resizeDrag = null" @lostpointercapture="resizeDrag = null"
        @dblclick="inspectorWidth = null" @keydown="resizeKey"
      />
      <TrajectoryInspector
        v-if="selectedRecord" :style="inspectorWidth ? { '--inspector-width': `${inspectorWidth}px` } : undefined"
        :record="selectedRecord" :section="selectedSection" :call="selectedCall" :detail="detail"
        @close="selected = null" @locate="target => locate?.(target)"
      />
    </div>
  </div>
</template>
