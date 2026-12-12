<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import ImagePreviewDialog from './ImagePreviewDialog.vue'
import MarkdownText from './MarkdownText.vue'
import MessageQueue from './MessageQueue.vue'
import PromptCard from './PromptCard.vue'
import ToolCall from './ToolCall.vue'
import QuickModel from './QuickModel.vue'
import UiIcon from './UiIcon.vue'
import { setToolGroupExpanded, toolGroupExpanded, toolGroupStatus, transcriptEntries } from '../stores/toolTranscript.js'
import { preferences } from '../stores/preferences.js'
import { slashMatches } from '../stores/slashCommands.js'
import { contextStats } from '../stores/chatStats.js'
import { clipboardImages, imageTypes, readDraftImage } from '../stores/chatImages.js'
import { isToastOnly, isWaitingPrompt } from '../stores/chatWidgets.js'
import { useAnchoredPopover } from '../composables/useAnchoredPopover.js'

const AssistantMessage = defineAsyncComponent(() => import('./widgets/AssistantMessage.vue'))
const WidgetBlock = defineAsyncComponent(() => import('./widgets/WidgetBlock.vue'))

const props = defineProps({
  chat: Object, name: String, channel: Boolean, focused: Boolean, visible: { type: Boolean, default: true },
  connected: Boolean, send: Function, queueAction: Function, interrupt: Function, older: Function, model: Object, inventory: Function, detail: Function,
  commandReply: Function, replyPrompt: Function, graphId: String, promote: Function, stopJob: Function, showInTrajectory: Function, reveal: Object,
  takeReveal: Function, parent: Object, readOnly: Boolean,
})
const list = ref()
const editor = ref()
const menu = ref()
const fileInput = ref()
const imageDialog = ref()
const dropActive = ref(false)
const menuId = useId()
const { anchor: usageAnchor, panel: usagePanel, panelId: usageId, onToggle: positionUsage } = useAnchoredPopover({ width: 252, maxHeight: 210, align: 'start' })
const usageOpen = ref(false)
const { anchor: jobsAnchor, panel: jobsPanel, panelId: jobsId, onToggle: positionJobs } = useAnchoredPopover({ width: 340, maxHeight: 240, align: 'start' })
const jobsOpen = ref(false)
// A sub-agent view keeps its parent's jobs in the footer, because jobs are listed per Creature.
const jobSource = computed(() => props.parent || props.chat)
const backgroundJobs = computed(() => (jobSource.value.jobs || []).filter(job => job.job_type === 'tool' && jobSource.value.promoted?.has(job.job_id)))
const subagentStatus = { running: 'Running', done: 'Completed', failed: 'Failed', interrupted: 'Interrupted' }
const editorFocused = ref(false)
const dismissed = ref(null)
const selected = ref(0)
const loadingCommands = ref(false)
const commandError = ref('')
let menuFrame = 0
const composing = ref(false)
const sending = ref(false)
const stick = ref(true)
const loadingOlder = ref(false)
let locating = null
const NEAR_TOP = 160
const OLDER_PAGES = 25
const transcript = computed(() => transcriptEntries(props.chat.messages.filter(row => !isToastOnly(row))))
const groupExpanded = calls => toolGroupExpanded(calls, !preferences.collapseTools)
const pendingPrompt = computed(() => props.chat.messages.find(isWaitingPrompt))
const visibleWaits = ref(new Set())
const hiddenWaits = computed(() => [...(props.chat.waitingWidgets || [])].filter(([id]) => !visibleWaits.value.has(id)))
function setWaitVisible(id, visible) {
  if (visible) visibleWaits.value.add(id)
  else visibleWaits.value.delete(id)
}
const slash = computed(() => !props.channel && !props.readOnly && !props.chat.attachments.length && /^\/[\w-]*$/.test(props.chat.draft))
const hasInput = computed(() => Boolean(props.chat.draft.trim() || props.chat.attachments.length))
const submitting = computed(() => sending.value || props.chat.submitting)
const sendDisabled = computed(() => submitting.value || props.readOnly || props.chat.addingImages
  || !hasInput.value || (!props.channel && !props.connected))
// The round button stops the turn while the Creature works and there is nothing to send.
const stopping = computed(() => props.interrupt && props.chat.processing && !props.channel && !props.readOnly && !hasInput.value
  && !submitting.value && !props.chat.addingImages)
const suggestions = computed(() => slash.value ? slashMatches(props.chat.draft, props.chat.inventory) : [])
const menuOpen = computed(() => props.visible && slash.value && editorFocused.value && !composing.value && dismissed.value !== props.chat.draft)
watch(() => props.chat.draft, () => { selected.value = 0; dismissed.value = null })
watch(suggestions, rows => { if (selected.value >= rows.length) selected.value = 0 })
watch(menuOpen, async active => {
  if (active && props.inventory) {
    loadingCommands.value = true
    commandError.value = ''
    try { await props.inventory() } catch (error) { commandError.value = error.message }
    finally { loadingCommands.value = false }
  }
})

function positionMenu() {
  if (!menuOpen.value || !editor.value || !menu.value) return
  const rect = editor.value.getBoundingClientRect()
  const left = Math.max(4, rect.left)
  const style = {
    left: `${left}px`, width: `${Math.max(0, Math.min(rect.right - left, window.innerWidth - left - 4))}px`,
    bottom: `${window.innerHeight - rect.top + 4}px`, maxHeight: `${Math.max(48, Math.min(250, rect.top - 8))}px`,
  }
  for (const [name, value] of Object.entries(style)) {
    if (menu.value.style[name] !== value) menu.value.style[name] = value
  }
  menuFrame = requestAnimationFrame(positionMenu)
}

watch(menuOpen, open => {
  if (open) { menu.value?.showPopover(); positionMenu() }
  else { cancelAnimationFrame(menuFrame); menu.value?.hidePopover() }
}, { flush: 'post' })
watch(selected, async index => {
  await nextTick()
  document.getElementById(`${menuId}-${index}`)?.scrollIntoView({ block: 'nearest' })
})
const context = computed(() => contextStats(props.chat.model, props.model, props.chat.settings))
const contextLabel = computed(() => context.value ? `${context.value.used.toLocaleString()} / ${context.value.limit.toLocaleString()} tokens` : '')
const cacheLabel = computed(() => props.chat.stats.cacheHit == null ? '' : `${props.chat.stats.cacheHit.toFixed(1)}%`)

function toggleUsage(event) {
  usageOpen.value = event.newState === 'open'
  positionUsage(event)
}

function toggleJobs(event) {
  jobsOpen.value = event.newState === 'open'
  positionJobs(event)
}

function jobDuration(seconds) {
  if (!Number.isFinite(seconds)) return '—'
  return seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 1 : 0)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`
}

async function promote(message) {
  if (!message.jobId || message.promoting) return
  message.promoting = true
  try { await props.promote?.(message.jobId) } finally { message.promoting = false }
}

function showInTrajectory(message) {
  if (message.jobId) props.showInTrajectory?.(`tool:${message.jobId}`)
}

// A trajectory record points at one message, or at the nearest context line of its kind.
async function findMessage(target) {
  if (!list.value || !target) return null
  if (target.id) {
    if (target.id.startsWith('tool:')) {
      const group = transcript.value.find(({ calls }) => calls?.length > 1 && calls.some(call => call.id === target.id))
      if (group && !groupExpanded(group.calls)) {
        setToolGroupExpanded(group.calls, true)
        await nextTick()
      }
    }
    return list.value?.querySelector(`[data-message-id="${CSS.escape(target.id)}"]`)
  }
  const rows = [...list.value.querySelectorAll(`.chat-message.context[data-kind="${CSS.escape(target.kind || '')}"]`)]
  const distance = row => Math.abs(Number(row.dataset.at) - target.at)
  return rows.reduce((best, row) => (best && distance(best) <= distance(row) ? best : row), null)
}

// Scroll to that message, paging back through history when it is not loaded yet.
async function locate(target) {
  locating = target
  const active = () => locating === target && props.visible && list.value
  try {
    let element = await findMessage(target)
    for (let page = 0; active() && !element && page < OLDER_PAGES && (!props.chat.history || props.chat.history.has_older); page++) {
      if (!(await props.older?.()) || !active()) break
      await nextTick()
      element = await findMessage(target)
    }
    if (!active()) return
    if (!element) {
      props.chat.notice = 'That message is not in the loaded history.'
      return
    }
    props.chat.notice = ''
    stick.value = false
    props.chat.scroll = null
    element.scrollIntoView({ block: 'center' })
    element.classList.add('located')
    setTimeout(() => element.classList.remove('located'), 1800)
  } finally {
    if (locating === target) locating = null
  }
}

function locateRevealed() {
  if (!props.visible || !list.value || props.reveal?.mode !== 'chat') return false
  const target = props.takeReveal?.(props.reveal.nonce)
  if (target) void locate(target)
  return Boolean(target)
}

function saveScroll() {
  if (!props.visible || !list.value) return
  stick.value = list.value.scrollHeight - list.value.clientHeight - list.value.scrollTop < 35
  props.chat.scroll = stick.value ? null : list.value.scrollTop
}

// Short logs cannot scroll far, so the trigger scales with the log instead of a fixed distance.
function nearTop() {
  return list.value.scrollTop < Math.min(NEAR_TOP, list.value.clientHeight / 3)
}

function scrollToSaved() {
  if (!props.visible || !list.value) return
  list.value.scrollTop = props.chat.scroll ?? list.value.scrollHeight
  saveScroll()
  props.chat.unread = 0
  if (nearTop()) void loadOlder()
}

function onScroll() {
  if (!props.visible || !list.value) return
  saveScroll()
  if (nearTop()) void loadOlder()
}

onMounted(() => nextTick(() => {
  if (!locateRevealed()) scrollToSaved()
}))
onBeforeUnmount(() => {
  locating = null
  cancelAnimationFrame(menuFrame)
  saveScroll()
})
watch([() => props.visible, () => props.reveal?.nonce], ([visible], [wasVisible]) => {
  if (visible) nextTick(() => { if (!locateRevealed() && !wasVisible) scrollToSaved() })
})
function followReply() {
  if (props.visible && stick.value && !locating && !loadingOlder.value) scrollToSaved()
}
watch(() => props.chat.messages.map(row => [row.id, row.content, row.state, row.commandState, row.images]), followReply, { flush: 'post' })

async function send() {
  const draft = props.chat.draft
  const attachments = [...props.chat.attachments]
  if (sendDisabled.value || composing.value) return
  sending.value = true
  try {
    if (await props.send(draft, attachments)) {
      if (props.chat.draft === draft) props.chat.draft = ''
      props.chat.attachments = props.chat.attachments.filter(image => !attachments.some(item => item.id === image.id))
      stick.value = true
      props.chat.scroll = null
      await nextTick()
      scrollToSaved()
    }
  } finally {
    sending.value = false
  }
}

async function addImages(files) {
  const chat = props.chat
  if (props.channel || props.readOnly || chat.addingImages || submitting.value || !files.length) return
  chat.addingImages = true
  chat.error = ''
  try {
    for (const file of files) {
      const attachment = await readDraftImage(file, chat.attachments)
      chat.attachments.push(attachment)
    }
  } catch (failure) { chat.error = failure.message }
  finally { chat.addingImages = false }
}

function chooseImages(event) {
  void addImages(Array.from(event.target.files))
  event.target.value = ''
}

function pasteImages(event) {
  if (props.channel) return
  const files = clipboardImages(event.clipboardData)
  if (!files.length) return
  if (!event.clipboardData?.getData('text/plain')) event.preventDefault()
  void addImages(files)
}

function fileDrag(event) {
  if (!event.dataTransfer?.types.includes('Files') || props.channel) return
  event.preventDefault()
  event.stopPropagation()
  dropActive.value = !submitting.value
}

function dropImages(event) {
  dropActive.value = false
  if (props.channel || !event.dataTransfer?.files.length) return
  event.preventDefault()
  event.stopPropagation()
  void addImages(Array.from(event.dataTransfer.files))
}

const openImage = image => imageDialog.value?.open(image)

function restoreImages() {
  const { draft, attachments } = props.chat.rejectedImage
  if (props.chat.draft || props.chat.attachments.length) return
  props.chat.draft = draft
  props.chat.attachments = attachments
  props.chat.rejectedImage = null
  editor.value?.focus()
}

// Earlier messages arrive as the reader approaches the top, keeping the line they were reading in place.
async function loadOlder() {
  if (locating || loadingOlder.value || !props.visible || !list.value?.clientHeight || !props.chat.history?.has_older) return
  loadingOlder.value = true
  try {
    for (let page = 0; page < OLDER_PAGES && props.chat.history?.has_older && nearTop(); page++) {
      const height = list.value.scrollHeight
      const scroll = list.value.scrollTop
      if (!(await props.older())) break
      await nextTick()
      if (!list.value || locating) break
      if (stick.value) scrollToSaved()
      else list.value.scrollTop = scroll + list.value.scrollHeight - height
    }
  } finally {
    loadingOlder.value = false
  }
}

function chooseCommand(item) {
  if (!item) return
  props.chat.draft = `/${item.name} `
  editor.value?.focus()
  nextTick(() => editor.value?.setSelectionRange(props.chat.draft.length, props.chat.draft.length))
}

function onKey(event) {
  if (event.isComposing || composing.value || event.keyCode === 229) return
  if (menuOpen.value && ['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) {
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') dismissed.value = props.chat.draft
    else if (suggestions.value.length) {
      const count = suggestions.value.length
      selected.value = (selected.value + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
    }
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    if (menuOpen.value) chooseCommand(suggestions.value[selected.value])
    else void send()
  }
}
</script>

<template>
  <div class="node-chat nodrag nopan nowheel" :class="{ 'focus-chat': focused }" :style="{ '--chat-text-size': preferences.chatTextSize + 'px' }">
    <div ref="list" class="chat-log" role="log" :aria-label="`${name} messages`" tabindex="0" @scroll="onScroll">
      <p v-if="loadingOlder" class="older-progress" role="status">Loading earlier messages…</p>
      <p v-if="!transcript.length" class="chat-empty">{{ channel ? 'No messages in this channel yet.' : readOnly ? 'No messages in this run.' : 'Send a message to begin.' }}</p>
      <template v-for="{ id, row, calls } in transcript" :key="id">
        <article v-if="calls" class="chat-message tool-activity">
          <ToolCall v-if="calls.length === 1" :message="calls[0]" :detail="detail" @promote="promote(calls[0])" @trajectory="showInTrajectory(calls[0])" @preview="openImage" />
          <template v-else>
            <details class="tool-disclosure tool-group" :open="groupExpanded(calls)">
              <summary @click.prevent="setToolGroupExpanded(calls, !groupExpanded(calls))">
                <strong>{{ calls.length }} tool calls</strong>
                <span v-for="status in toolGroupStatus(calls)" :key="status.state" class="tool-status" :class="status.state">{{ status.label }}</span>
              </summary>
              <div v-if="groupExpanded(calls)" class="tool-group-list">
                <ToolCall v-for="call in calls" :key="call.id" :message="call" :detail="detail" @promote="promote(call)" @trajectory="showInTrajectory(call)" @preview="openImage" />
              </div>
            </details>
          </template>
        </article>
        <article
          v-else-if="!isWaitingPrompt(row)" class="chat-message" :class="[row.role, row.kind, { 'own-message': row.role === 'user' || row.own }]"
          :data-message-id="row.id" :data-kind="row.role === 'context' ? row.kind : undefined" :data-at="row.role === 'context' ? row.at : undefined"
        >
          <strong :class="{ 'visually-hidden': row.own || ['user', 'assistant', 'prompt', 'widget'].includes(row.role) }">
            <template v-if="row.role === 'subagent'">
              <UiIcon name="subagent" />{{ row.by }} · {{ row.phase === 'start' ? 'Sub-agent started' : 'Sub-agent result' }}
            </template>
            <template v-else>{{ row.own ? 'You' : row.by || name }}<span v-if="row.kind && row.role !== 'context'"> · {{ row.kind }}</span></template>
          </strong>
          <PromptCard v-if="row.role === 'prompt'" :prompt="row" />
          <WidgetBlock v-else-if="row.role === 'widget' && visible && chat.ui" :row="row" :chat="chat" @resize="followReply"
            @wait-visible="setWaitVisible(row.eventId, $event)" />
          <AssistantMessage v-else-if="row.role === 'assistant' && chat.ui && row.content?.includes('<')" :row="row" :chat="chat" :visible="visible" @resize="followReply" @preview="openImage" />
          <MarkdownText v-else-if="row.content && ['assistant', 'channel', 'inbound'].includes(row.role)" :content="row.content" :preview-images="row.role === 'assistant'" @preview="openImage" />
          <div v-else-if="row.content" class="message-text">{{ row.content }}</div>
          <span v-if="row.role === 'subagent' && row.phase === 'result'" class="tool-status subagent-status" :class="row.state">
            {{ subagentStatus[row.state] }}<template v-if="row.turns != null"> · {{ row.turns }} {{ row.turns === 1 ? 'turn' : 'turns' }}</template><template v-if="row.duration != null"> · {{ Number(row.duration).toFixed(1) }} s</template>
          </span>
          <div v-if="row.images?.length" class="message-images">
            <button v-for="(item, index) in row.images" :key="index" type="button" class="image-thumbnail" :class="{ 'assistant-image-thumbnail': row.role === 'assistant' }" :aria-label="`Preview ${item.name}`" @click="openImage(item)">
              <img :src="item.url" :alt="item.name" loading="lazy" />
            </button>
          </div>
          <div v-if="row.confirmation" class="command-confirmation">
            <p>{{ row.confirmation.message }}</p>
            <div class="command-actions">
              <button type="button" :disabled="row.commandState === 'sending'" @click="commandReply(row, true)">{{ row.commandState === 'sending' ? 'Confirming…' : 'Confirm' }}</button>
              <button type="button" :disabled="row.commandState === 'sending'" @click="commandReply(row, false)">Cancel</button>
            </div>
          </div>
          <button v-if="row.detail" class="older" @click="detail(row)">Show full message</button>
        </article>
      </template>
    </div>
    <div v-if="visible && hiddenWaits.length" class="waiting-widgets">
      <button v-for="[id, title] in hiddenWaits" :key="id" type="button" @click="locate({ id: 'widget:' + id })">
        <UiIcon name="layers" />
        <span>Input needed · {{ title }}</span>
        <strong>Show</strong>
      </button>
    </div>
    <MessageQueue
      v-if="queueAction && chat.messageQueue.messages.length"
      :queue="chat.messageQueue" :action="queueAction" :can-steer="chat.processing && !pendingPrompt"
    />
    <div v-if="pendingPrompt" class="prompt-composer">
      <p v-if="chat.error" role="alert" class="error">{{ chat.error }}</p>
      <p v-else-if="!connected" role="status" class="prompt-outcome">Waiting for the Creature to reconnect…</p>
      <PromptCard :prompt="pendingPrompt" :reply="replyPrompt" :disabled="!connected" />
      <button v-if="interrupt" type="button" class="text-button prompt-stop" @click="interrupt()">Stop</button>
    </div>
    <form v-else class="composer" @submit.prevent="send">
      <p v-if="chat.error" role="alert" class="error">{{ chat.error }}</p>
      <p v-else-if="submitting" role="status">Sending…</p>
      <p v-else-if="chat.notice" role="status">{{ chat.notice }}</p>
      <button v-if="chat.rejectedImage && !hasInput" type="button" class="older" @click="restoreImages">Restore image draft</button>
      <div v-if="!channel && !readOnly" :id="menuId" ref="menu" popover="manual" role="listbox" class="command-menu" aria-label="Available commands">
        <div v-for="(item, index) in suggestions" :id="`${menuId}-${index}`" :key="item.name" role="option" :aria-selected="index === selected" @mousedown.prevent @click="chooseCommand(item)">
          <code>/{{ item.name }}</code><span v-if="item.description">{{ item.description }}</span>
        </div>
        <p v-if="!suggestions.length" role="status">{{ loadingCommands ? 'Loading commands…' : commandError || 'No matching commands' }}</p>
      </div>
      <div class="composer-input" :class="{ 'image-drop-active': dropActive }" @dragenter="fileDrag" @dragover="fileDrag" @dragleave="event => { if (!event.currentTarget.contains(event.relatedTarget)) dropActive = false }" @drop="dropImages">
        <div v-if="chat.attachments.length" class="draft-images">
          <div v-for="item in chat.attachments" :key="item.id" class="draft-image">
            <button type="button" class="image-thumbnail" :aria-label="`Preview ${item.name}`" @click="openImage(item)"><img :src="item.url" :alt="item.name" /></button>
            <button type="button" class="remove-image" :aria-label="`Remove ${item.name}`" :disabled="submitting" @click="chat.attachments = chat.attachments.filter(image => image.id !== item.id)">×</button>
          </div>
        </div>
        <textarea
          ref="editor" v-model="chat.draft" rows="1" :aria-label="`Message ${name}`" :disabled="readOnly"
          :placeholder="readOnly ? 'This sub-agent run is read-only.' : channel ? `Message #${name}` : `Message ${name}`"
          :role="channel ? undefined : 'combobox'" :aria-autocomplete="channel ? undefined : 'list'"
          :aria-controls="channel ? undefined : menuId" :aria-expanded="channel ? undefined : menuOpen"
          :aria-activedescendant="menuOpen && suggestions.length ? `${menuId}-${selected}` : undefined"
          @focus="editorFocused = true" @blur="editorFocused = false" @paste="pasteImages"
          @keydown="onKey" @compositionstart="composing = true" @compositionend="composing = false"
        />
        <div class="composer-row">
          <template v-if="!channel && !readOnly">
            <input ref="fileInput" type="file" :accept="imageTypes.join(',')" multiple hidden @change="chooseImages" />
            <button type="button" class="attach-image" aria-label="Add images" title="Add images" :disabled="chat.addingImages || submitting" @click="fileInput?.click()" />
          </template>
          <div class="composer-spacer" />
          <QuickModel v-if="!channel && graphId && model?.creature_id" :graph-id="graphId" :creature="model" :chat="chat" />
          <button v-if="stopping" type="button" class="send stop" aria-label="Stop" title="Stop" @click="interrupt()" />
          <button v-else type="submit" class="send" :disabled="sendDisabled" aria-label="Send message" />
        </div>
      </div>
    </form>
    <footer v-if="!channel" class="chat-footer" :class="{ 'usage-open': usageOpen }">
      <span v-if="chat.stats.turns != null">{{ chat.stats.turns }} {{ chat.stats.turns === 1 ? 'turn' : 'turns' }}</span>
      <template v-if="backgroundJobs.length">
        <button ref="jobsAnchor" :popovertarget="jobsId" :aria-expanded="jobsOpen" aria-haspopup="dialog" class="chat-jobs-button" type="button">
          {{ backgroundJobs.length }} {{ backgroundJobs.length === 1 ? 'job' : 'jobs' }} running
        </button>
        <section :id="jobsId" ref="jobsPanel" popover="auto" role="dialog" aria-label="Background jobs" class="chat-jobs-panel" @toggle="toggleJobs">
          <div v-for="job in backgroundJobs" :key="job.job_id" class="job-row">
            <div class="job-text">
              <strong>{{ job.type_name || job.job_type }}</strong>
              <span>{{ job.state }} · {{ jobDuration(job.duration) }} · {{ job.output_lines }} lines</span>
            </div>
            <button type="button" class="older" @click="stopJob(job.job_id)">Stop</button>
          </div>
          <p v-if="chat.jobsError" role="alert" class="error">{{ chat.jobsError }}</p>
        </section>
      </template>
      <template v-if="context || cacheLabel">
        <button ref="usageAnchor" :popovertarget="usageId" :aria-expanded="usageOpen" aria-haspopup="dialog" class="chat-usage-button" type="button" :aria-label="context ? `Context used ${context.percent}%, view usage` : 'View usage'">
          <template v-if="context">
            <span class="context-ring" :style="{ '--context-fill': `${context.percent}%` }" aria-hidden="true" />
            <span>{{ context.percent }}%</span>
          </template>
          <span v-else>Usage</span>
          <span class="composer-chevron" aria-hidden="true" />
        </button>
        <section :id="usageId" ref="usagePanel" popover="auto" role="dialog" aria-label="Conversation usage" class="chat-usage-panel" @toggle="toggleUsage">
          <div v-if="context" class="usage-context">
            <div class="usage-row"><span>Context window</span><strong>{{ context.percent }}%</strong></div>
            <div class="usage-meter" aria-hidden="true"><span :style="{ width: `${context.percent}%` }" /></div>
            <small>{{ contextLabel }}</small>
          </div>
          <div v-if="cacheLabel" class="usage-row usage-cache"><span>Cache hit</span><strong>{{ cacheLabel }}</strong></div>
        </section>
      </template>
      <span v-if="cacheLabel && context" class="chat-stat-cache">Cache hit · {{ cacheLabel }}</span>
      <span v-if="!connected">Reconnecting…</span>
    </footer>
    <ImagePreviewDialog ref="imageDialog" />
  </div>
</template>
