<script setup>
import { computed, ref, useId, watch } from 'vue'
import { clipJson, formatJson } from '../json.js'
import { toolMediaSummary, toolOutputText } from '../stores/toolMedia.js'
import { presentTool } from '../stores/toolTranscript.js'
import CodeBlock from './CodeBlock.vue'
import FileToolPreview from './FileToolPreview.vue'
import ImagePreviewDialog from './ImagePreviewDialog.vue'
import MarkdownText from './MarkdownText.vue'
import PromptSource from './PromptSource.vue'
import ToolMedia from './ToolMedia.vue'
import UiIcon from './UiIcon.vue'

const props = defineProps({ record: Object, section: Object, call: Object, detail: Function })
const emit = defineEmits(['close', 'locate'])
const panelId = useId()
const tab = ref('overview')
const copied = ref('')
const wrap = ref(true)
const imageDialog = ref()
let copiedTimer

const TABS = {
  user: ['overview', 'preview', 'raw'],
  assistant: ['overview', 'preview', 'raw'],
  inbound: ['overview', 'preview', 'raw'],
  tool: ['overview', 'payload', 'result', 'timing'],
  subagent: ['overview', 'task', 'result', 'tools'],
  context: ['overview', 'raw'],
  error: ['overview', 'raw'],
  job: ['overview'],
  call: ['overview'],
  prompt: ['overview', 'base', 'framework', 'graph', 'appends'],
}
const LABEL = {
  overview: 'Overview', preview: 'Preview', raw: 'Raw', payload: 'Payload', result: 'Result',
  timing: 'Timing', task: 'Task', tools: 'Tools',
  base: 'Instructions', framework: 'Framework', graph: 'Graph', appends: 'Appended',
}
const KIND = {
  user: 'User', assistant: 'Assistant', tool: 'Tool', subagent: 'Sub-agent', inbound: 'Inbound',
  context: 'Context', error: 'Error', job: 'Job', call: 'Call', prompt: 'System',
}
const STATE = { running: 'Running', done: 'Done', failed: 'Failed', interrupted: 'Interrupted', cancelled: 'Cancelled' }
const CONTEXT = {
  in: 'In the model context', cleared: 'Cleared from the model context',
  compacted: 'Replaced by a summary', unknown: 'Not known',
}
const CLIP = 600

const detail = computed(() => props.record.detail || {})
// The parts a system prompt is built from; empty parts get no tab.
const promptParts = computed(() => ({
  base: detail.value.base || '',
  framework: detail.value.framework || '',
  graph: detail.value.graph || '',
  appends: (detail.value.appends || []).join('\n\n'),
}))
const tabs = computed(() => (TABS[props.record.kind] || ['overview'])
  .filter(id => props.record.kind !== 'prompt' || id === 'overview' || promptParts.value[id])
  .map(id => ({ id, label: LABEL[id] })))
const usage = computed(() => props.record.usage || props.call?.usage || detail.value.usage || null)
const location = computed(() => [
  props.section ? (props.section.turn === null ? 'Between turns' : `Turn ${props.section.index}`) : '',
  props.record.call != null ? `Call ${props.record.call}` : '',
].filter(Boolean).join(' · '))

function clip(value, limit = CLIP) {
  const source = String(value ?? '')
  return source.length > limit ? `${source.slice(0, limit)}…` : source
}

function duration(milliseconds) {
  if (milliseconds == null) return 'Not recorded'
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`
  return `${(milliseconds / 1000).toFixed(milliseconds < 10000 ? 2 : 1)} s`
}

function clock(milliseconds) {
  return milliseconds == null ? 'Not recorded' : new Date(milliseconds).toLocaleString()
}

const payloadText = computed(() => detail.value.args == null ? '' : formatJson(detail.value.args))
const resultText = computed(() => props.record.kind === 'tool' ? toolOutputText(detail.value) : detail.value.error || detail.value.output || '')
const resultMedia = computed(() => detail.value.media || [])
const toolView = computed(() => props.record.kind === 'tool' ? presentTool({
  by: detail.value.name, args: detail.value.args, content: resultText.value, state: props.record.state,
  canvasPreview: detail.value.canvasPreview, details: { args: detail.value.argsTruncated, result: detail.value.resultTruncated },
}) : null)
const toolPreview = computed(() => toolView.value?.preview)
const fileTitle = computed(() => toolPreview.value?.diff ? 'Applied diff' : detail.value.name === 'write' ? 'Written content' : 'File content')
const displayOutput = computed(() => toolPreview.value && ['done', 'running'].includes(props.record.state)
  ? '' : toolView.value?.output ?? resultText.value)
const rawText = computed(() => {
  switch (props.record.kind) {
    case 'user': case 'assistant': case 'inbound': return detail.value.content || ''
    case 'error': return detail.value.error || ''
    case 'tool': return JSON.stringify({ args: detail.value.args ?? null, output: detail.value.output || '', error: detail.value.error || '', exit_code: detail.value.exitCode }, null, 2)
    default: return JSON.stringify(detail.value, null, 2)
  }
})
// Raw text is prose for messages and errors; the rest of the records serialize their detail as JSON.
const rawLanguage = computed(() => ['user', 'assistant', 'inbound', 'error'].includes(props.record.kind) ? 'text' : 'json')

const previews = computed(() => {
  switch (props.record.kind) {
    case 'user': case 'inbound':
      return [{ tab: 'preview', title: 'Content', text: clip(detail.value.content) }]
    case 'assistant':
      return [
        ...(detail.value.thinking ? [{ tab: 'raw', title: 'Thinking', text: clip(detail.value.thinking) }] : []),
        { tab: 'preview', title: 'Content', text: clip(detail.value.content) },
      ]
    case 'tool':
      return [
        { tab: 'payload', title: 'Payload', language: 'json', ...clipJson(payloadText.value) },
        { tab: 'result', title: 'Result', text: [clip(resultText.value), toolMediaSummary(resultMedia.value)].filter(Boolean).join(' · ') },
      ]
    case 'subagent':
      return [
        { tab: 'task', title: 'Task', text: clip(detail.value.task) },
        { tab: 'result', title: 'Result', text: clip(resultText.value) },
      ]
    case 'context': case 'error':
      return [{ tab: 'raw', title: props.record.kind === 'error' ? 'Error' : 'Raw', text: clip(rawText.value) }]
    case 'call':
      return [{ tab: 'overview', title: 'Output', text: clip(props.call?.text) }]
    case 'prompt':
      return promptParts.value.base ? [{ tab: 'base', title: 'Instructions', text: clip(promptParts.value.base) }] : []
    default:
      return []
  }
})

// The chat message this record belongs to. Assistant text has no stable message of its own, so it gets no link.
const chatTarget = computed(() => {
  const record = props.record
  if (record.kind === 'tool' && record.jobId) return { id: `tool:${record.jobId}` }
  if (record.kind === 'user') return { id: record.id }
  if (record.kind === 'inbound' && record.detail?.deliveryId) return { id: `inbound:${record.detail.deliveryId}` }
  if (record.kind === 'context' && ['Context cleared', 'Context compacted'].includes(record.title)) {
    return { kind: record.title === 'Context cleared' ? 'cleared' : 'compacted', at: record.startedAt }
  }
  return null
})

const usageRows = computed(() => usage.value
  ? [['Input', usage.value.prompt], ['Output', usage.value.completion], ['Cache read', usage.value.cached], ['Reasoning', usage.value.reasoning], ['Total', usage.value.total]]
    .filter(([, value]) => value != null)
  : [])
const cacheRows = computed(() => detail.value.cache
  ? [['Cache read', detail.value.cache.read], ['Cache write', detail.value.cache.write], ['Hit ratio', detail.value.cache.ratio == null ? null : `${(detail.value.cache.ratio * 100).toFixed(1)}%`]]
    .filter(([, value]) => value != null)
  : [])

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = label
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = '' }, 1500)
  } catch { copied.value = '' }
}

watch(() => props.record.id, () => { tab.value = 'overview'; copied.value = '' })
</script>

<template>
  <aside class="trajectory-inspector" aria-label="Record details">
    <div class="inspector-header">
      <button type="button" class="icon-button inspector-back" aria-label="Back to the list" @click="emit('close')"><UiIcon name="back" /></button>
      <span class="trajectory-tag" :class="record.kind">
        <UiIcon :name="record.kind" />
        <span class="trajectory-tag-label">{{ KIND[record.kind] }}</span>
      </span>
      <span class="inspector-location">{{ location }}</span>
      <button v-if="chatTarget" type="button" class="text-button inspector-locate" @click="emit('locate', chatTarget)">Locate in chat</button>
      <button type="button" class="icon-button inspector-close" aria-label="Close details" @click="emit('close')">×</button>
    </div>
    <div class="inspector-tabs" role="tablist" aria-label="Record details">
      <button
        v-for="item in tabs" :id="`${panelId}-${item.id}`" :key="item.id" type="button" role="tab"
        :aria-selected="tab === item.id" :aria-controls="panelId" @click="tab = item.id"
      >{{ item.label }}</button>
    </div>
    <div :id="panelId" class="inspector-body" role="tabpanel" :aria-labelledby="`${panelId}-${tab}`">
      <p v-if="record.truncated" class="inspector-note">
        This record is a bounded preview.
        <button v-if="props.detail" type="button" @click="props.detail(record.id)">Load full record</button>
      </p>
      <template v-if="tab === 'overview'">
        <dl class="inspector-facts">
          <template v-if="record.kind === 'prompt'">
            <div><dt>Length</dt><dd>{{ (detail.text || '').length.toLocaleString() }} chars</dd></div>
            <div><dt>Fetched</dt><dd>{{ clock(detail.fetchedAt) }}</dd></div>
          </template>
          <template v-else>
            <div><dt>Status</dt><dd :class="{ failed: record.state === 'failed' }">{{ STATE[record.state] || record.state }}</dd></div>
            <div><dt>Duration</dt><dd>{{ duration(record.durationMs) }}</dd></div>
            <div v-for="[label, value] in usageRows" :key="label"><dt>{{ label }}</dt><dd>{{ value.toLocaleString() }}</dd></div>
            <div v-for="[label, value] in cacheRows" :key="label"><dt>{{ label }}</dt><dd>{{ typeof value === 'number' ? value.toLocaleString() : value }}</dd></div>
            <div v-if="!['call', 'context', 'job'].includes(record.kind)"><dt>Context</dt><dd>{{ CONTEXT[record.context] }}</dd></div>
          </template>
        </dl>
        <p v-if="record.kind === 'prompt'" class="inspector-note">Current version only. KT refreshes the graph block on topology changes and does not record prompt history.</p>
        <section v-for="block in previews" :key="block.title" class="inspector-preview">
          <h3>
            <button v-if="block.tab !== 'overview'" type="button" @click="tab = block.tab">{{ block.title }} ›</button>
            <template v-else>{{ block.title }}</template>
          </h3>
          <CodeBlock v-if="block.language && block.text" :code="block.text" :language="block.language" :truncated="block.truncated" />
          <pre v-else>{{ block.text || '—' }}</pre>
        </section>
      </template>
      <template v-else-if="tab === 'preview'">
        <MarkdownText v-if="detail.content" :content="detail.content" />
        <p v-else class="inspector-note">No content recorded.</p>
      </template>
      <template v-else-if="tab === 'raw'">
        <div class="inspector-actions">
          <button type="button" @click="copy(rawText, 'raw')">{{ copied === 'raw' ? 'Copied' : 'Copy raw' }}</button>
        </div>
        <CodeBlock v-if="rawText" :code="rawText" :language="rawLanguage" />
        <pre v-else class="inspector-code">—</pre>
      </template>
      <template v-else-if="tab === 'payload'">
        <div class="inspector-actions">
          <button type="button" @click="copy(payloadText, 'payload')">{{ copied === 'payload' ? 'Copied' : 'Copy payload' }}</button>
        </div>
        <CodeBlock v-if="payloadText" :code="payloadText" />
        <p v-else class="inspector-note">No payload recorded.</p>
      </template>
      <template v-else-if="tab === 'result'">
        <div v-if="displayOutput" class="inspector-actions">
          <button type="button" @click="copy(resultText, 'result')">{{ copied === 'result' ? 'Copied' : 'Copy result' }}</button>
          <button type="button" :aria-pressed="wrap" @click="wrap = !wrap">Wrap lines</button>
        </div>
        <pre v-if="displayOutput" class="inspector-code" :class="{ nowrap: !wrap, failed: record.state === 'failed' }">{{ displayOutput }}</pre>
        <FileToolPreview v-if="toolPreview" :preview="toolPreview" :title="fileTitle" :path="toolView.path" :totals="toolView.totals" :written="detail.name === 'write'" />
        <ToolMedia v-if="resultMedia.length" :items="resultMedia" @preview="imageDialog.open($event)" />
        <p v-if="!displayOutput && !toolPreview && !resultMedia.length && !record.truncated && record.state !== 'running'" class="inspector-note">No output recorded.</p>
      </template>
      <template v-else-if="tab === 'timing'">
        <dl class="inspector-facts">
          <div><dt>Started</dt><dd>{{ clock(record.startedAt) }}</dd></div>
          <div><dt>Ended</dt><dd>{{ clock(record.endedAt) }}</dd></div>
          <div><dt>Duration</dt><dd>{{ duration(record.durationMs) }}</dd></div>
        </dl>
      </template>
      <template v-else-if="tab === 'task'">
        <pre class="inspector-code">{{ detail.task || 'No task recorded.' }}</pre>
      </template>
      <template v-else-if="tab === 'tools'">
        <ul v-if="record.children?.length" class="inspector-tools">
          <li v-for="child in record.children" :key="child.key">
            <strong>{{ child.tool || 'Tool' }}</strong>
            <span>{{ child.activity }}</span>
            <span v-if="child.detail">{{ child.detail }}</span>
          </li>
        </ul>
        <p v-else class="inspector-note">No tool activity recorded.</p>
      </template>
      <template v-else-if="tab === 'base'">
        <div class="inspector-actions">
          <button type="button" @click="copy(promptParts.base, 'base')">{{ copied === 'base' ? 'Copied' : 'Copy instructions' }}</button>
        </div>
        <pre class="inspector-code">{{ promptParts.base }}</pre>
      </template>
      <template v-else-if="tab === 'framework'">
        <div class="inspector-actions">
          <button type="button" @click="copy(promptParts.framework, 'framework')">{{ copied === 'framework' ? 'Copied' : 'Copy framework' }}</button>
        </div>
        <PromptSource :text="promptParts.framework" :ranges="detail.framework_ranges" label="Framework" />
      </template>
      <template v-else-if="tab === 'graph'">
        <div class="inspector-actions">
          <button type="button" @click="copy(promptParts.graph, 'graph')">{{ copied === 'graph' ? 'Copied' : 'Copy graph block' }}</button>
          <span class="inspector-flag">Refreshed on topology changes</span>
        </div>
        <PromptSource :text="promptParts.graph" label="Graph topology" />
      </template>
      <template v-else-if="tab === 'appends'">
        <pre v-for="(text, index) in detail.appends" :key="index" class="inspector-code">{{ text }}</pre>
      </template>
    </div>
    <ImagePreviewDialog ref="imageDialog" />
  </aside>
</template>
