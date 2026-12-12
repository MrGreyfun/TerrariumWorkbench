<script setup>
import { computed, ref } from 'vue'
import { presentTool, toolStatus } from '../stores/toolTranscript.js'
import { preferences } from '../stores/preferences.js'
import CodeBlock from './CodeBlock.vue'
import FileToolPreview from './FileToolPreview.vue'
import ToolMedia from './ToolMedia.vue'

const props = defineProps({ message: Object, detail: Function })
const emit = defineEmits(['promote', 'trajectory', 'preview'])
// Tools that wait for the user cannot move to the background: nobody would be left to answer them.
const INTERACTIVE_TOOLS = new Set(['ask_user', 'show_card'])
const expanded = computed(() => props.message.expanded ?? !preferences.collapseTools)
const view = computed(() => presentTool(props.message, expanded.value))
const canPromote = computed(() => props.message.state === 'running' && Boolean(props.message.jobId)
  && !props.message.promoted && !props.message.startedInBackground && !INTERACTIVE_TOOLS.has(props.message.by))
const statusLabel = computed(() => (props.message.promoted && props.message.state === 'running'
  ? 'In background'
  : toolStatus[props.message.state]))
const copyStatus = ref('')
// A shell command and a Python snippet both read as source above the output it produced.
const terminal = computed(() => (props.message.by === 'python'
  ? { source: view.value.code, language: 'python', label: 'Python code', output: 'Python output', copy: 'Copy code', failure: 'Could not copy code' }
  : { source: view.value.command, language: String(view.value.shell || 'bash').toLowerCase(), label: 'Command', output: 'Command output', copy: 'Copy command', failure: 'Could not copy command' }))
const hasTerminal = computed(() => ['bash', 'python'].includes(props.message.by) && Boolean(terminal.value.source || view.value.output))
const fileTitle = computed(() => view.value.preview?.diff ? 'Applied diff' : props.message.by === 'write' ? 'Written content' : 'File content')
const generic = computed(() => view.value.action === props.message.by)
const showOutput = computed(() => view.value.output && (!view.value.preview || !['done', 'running'].includes(props.message.state)))
const hasMedia = computed(() => Boolean(props.message.media?.length))
const empty = computed(() => props.message.state === 'done' && !hasMedia.value && !props.message.details?.result)

async function copySource() {
  try {
    await navigator.clipboard.writeText(terminal.value.source)
    copyStatus.value = 'Copied'
  } catch {
    copyStatus.value = terminal.value.failure
  }
}

async function loadDetails() {
  const message = props.message
  if (message.loadingDetail) return
  message.loadingDetail = true
  try {
    await props.detail(message)
  } finally {
    message.loadingDetail = false
  }
}
</script>

<template>
  <details class="tool-disclosure tool-call" :open="expanded" :data-message-id="message.id">
    <summary @click.prevent="message.expanded = !expanded">
      <strong :title="message.by">{{ view.action }}</strong>
      <span v-if="view.summary || view.totals" class="tool-summary-text" :title="view.path || view.summary">
        <span v-if="view.summary" class="tool-summary-label">{{ view.summary }}<template v-if="view.totals"> ·</template></span>
        <span v-if="view.totals" class="tool-diff-totals"><span class="added">+{{ view.totals.added }}</span> <span class="removed">-{{ view.totals.removed }}</span></span>
      </span>
      <span v-if="message.promoted" class="tool-flag">Moved to background</span>
      <span v-if="message.delivered" class="tool-flag">Result delivered</span>
      <span class="tool-status" :class="message.state">
        {{ statusLabel }}<template v-if="message.exitCode != null && message.exitCode >= 0"> · exit {{ message.exitCode }}</template>
      </span>
      <button
        v-if="canPromote" type="button" class="tool-bg" :disabled="message.promoting"
        title="Move to background — the Creature keeps working" aria-label="Move task to background"
        @click.stop.prevent="emit('promote')"
      >{{ message.promoting ? 'Moving…' : '→ bg' }}</button>
    </summary>
    <div v-if="message.expanded" class="tool-body">
      <div v-if="hasTerminal" class="tool-terminal">
        <div v-if="terminal.source" class="terminal-header">
          <div class="terminal-command">
            <div v-if="view.shell || view.directory" class="terminal-context">{{ [view.shell, view.directory].filter(Boolean).join(' · ') }}</div>
            <CodeBlock :code="terminal.source" :language="terminal.language" tabindex="0" :aria-label="terminal.label" />
          </div>
          <button type="button" class="text-button terminal-copy" @click="copySource">{{ copyStatus || terminal.copy }}</button>
          <span class="visually-hidden" role="status">{{ copyStatus }}</span>
        </div>
        <pre v-if="view.output" class="tool-code terminal-output" tabindex="0" :aria-label="terminal.output"><code>{{ view.output }}</code></pre>
        <p v-else-if="empty" class="tool-empty">No output.</p>
      </div>
      <template v-else>
        <code v-if="view.path && !view.preview" class="tool-path">{{ view.path }}</code>
        <!-- Only a tool without a presentation of its own lists its arguments; the others show what they did instead. -->
        <div v-if="view.rawArgs && view.action === message.by" class="tool-section">
          <span>Arguments</span>
          <pre class="tool-code" tabindex="0" aria-label="Tool arguments"><code>{{ view.rawArgs }}</code></pre>
        </div>
        <!-- What the call asked for comes before what came back from it. -->
        <div v-if="view.requested" class="tool-section">
          <span>Requested changes</span>
          <pre class="tool-code" tabindex="0" aria-label="Requested changes"><code>{{ view.requested }}</code></pre>
        </div>
        <div v-if="showOutput || (generic && hasMedia)" class="tool-section">
          <span>{{ view.outputLabel }}</span>
          <pre v-if="showOutput" class="tool-code" tabindex="0" :aria-label="view.outputLabel"><code>{{ view.output }}</code></pre>
          <ToolMedia v-if="generic" :items="message.media" @preview="emit('preview', $event)" />
        </div>
        <FileToolPreview v-if="view.preview" :preview="view.preview" :title="fileTitle" :path="view.path" :totals="view.totals" :written="message.by === 'write'" />
        <p v-if="!view.output && !view.preview && empty" class="tool-empty">No output.</p>
      </template>
      <ToolMedia v-if="!generic" :items="message.media" @preview="emit('preview', $event)" />
      <div class="tool-actions">
        <button v-if="detail && Object.keys(message.details || {}).length" type="button" class="older" :disabled="message.loadingDetail" @click="loadDetails">
          {{ message.loadingDetail ? 'Loading…' : 'Load full details' }}
        </button>
        <span v-if="message.jobId" class="tool-trajectory">
          <button type="button" class="tool-trajectory-link" @click="emit('trajectory')">View in trajectory</button>
        </span>
      </div>
    </div>
  </details>
</template>
