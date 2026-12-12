<!-- Adapted from KohakuTerrarium for Workbench native controls, shared state and styling. -->
<template>
  <!-- One kt.ui node; layout nodes recurse into UiNode for their children. -->
  <template v-if="visible">
    <div v-if="type === 'stack'" class="ktui-stack" :class="[`ktui-gap-${node.gap || 'md'}`, `ktui-align-${node.align || 'stretch'}`, { 'ktui-row': node.direction === 'row', 'ktui-wrap': flag(node.wrap) }]">
      <UiNode v-for="(child, i) in children" :key="i" :node="child" :scope="scope" :path="`${path}.children[${i}]`" />
    </div>
    <div v-else-if="type === 'grid'" class="ktui-grid" :class="`ktui-gap-${node.gap || 'md'}`" :style="{ gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))` }">
      <UiNode v-for="(child, i) in children" :key="i" :node="child" :scope="scope" :path="`${path}.children[${i}]`" />
    </div>
    <div v-else-if="type === 'card'" class="ktui-card">
      <div v-if="node.title || node.subtitle" class="ktui-card-header">
        <span class="ktui-section-title">{{ text(node.title) }}</span>
        <span v-if="node.subtitle" class="ktui-note">{{ text(node.subtitle) }}</span>
      </div>
      <UiNode v-for="(child, i) in children" :key="i" :node="child" :scope="scope" :path="`${path}.children[${i}]`" />
    </div>
    <section v-else-if="type === 'section'" class="ktui-section">
      <div v-if="node.title" class="ktui-section-title">{{ text(node.title) }}</div>
      <UiNode v-for="(child, i) in children" :key="i" :node="child" :scope="scope" :path="`${path}.children[${i}]`" />
    </section>
    <div v-else-if="type === 'tabs'" class="ktui-tabs">
      <div class="ktui-tab-list" role="group" aria-label="Tabs">
        <button v-for="{ tab, i } in tabs" :key="i" type="button" :aria-pressed="activeTab === i" @click="setUi({ tab: i })">
          {{ text(tab.label) }}
        </button>
      </div>
      <template v-for="{ tab, i } in tabs" :key="i">
        <div v-show="activeTab === i" class="ktui-section">
          <UiNode v-for="(child, j) in tab.children || []" :key="j" :node="child" :scope="scope" :path="`${path}.children[${i}].children[${j}]`" />
        </div>
      </template>
    </div>
    <hr v-else-if="type === 'divider'" class="ktui-divider" />
    <details v-else-if="type === 'accordion'" class="ktui-accordion" :open="accordionOpen" data-test="ktui-accordion" @toggle="onAccordionToggle">
      <summary class="ktui-accordion-title">{{ text(node.title) }}</summary>
      <div class="ktui-accordion-body">
        <UiNode v-for="(child, i) in children" :key="i" :node="child" :scope="scope" :path="`${path}.children[${i}]`" />
      </div>
    </details>

    <div v-else-if="type === 'text'" class="ktui-text" :class="[`ktui-text-${node.size || 'md'}`, { 'ktui-muted': flag(node.muted) }]">
      <MarkdownText :content="text(node.value)" />
    </div>
    <component :is="`h${headingLevel}`" v-else-if="type === 'heading'" class="ktui-heading" :class="`ktui-h${headingLevel}`">{{ text(node.value) }}</component>
    <span v-else-if="type === 'badge'" class="ktui-badge" :class="`ktui-tone-${node.tone || 'neutral'}`">{{ text(node.value) }}</span>
    <div v-else-if="type === 'stat'" class="ktui-stat" :class="`ktui-tone-${node.tone || 'neutral'}`">
      <div v-if="node.label" class="ktui-stat-label">{{ text(node.label) }}</div>
      <div class="ktui-stat-value" data-test="ktui-stat-value">{{ text(node.value) }}<UiSparkline v-if="node.trend !== undefined" :data="listOf(node.trend)" /></div>
      <div v-if="node.hint" class="ktui-stat-hint">{{ text(node.hint) }}</div>
    </div>
    <aside v-else-if="type === 'callout'" class="ktui-callout" :class="`ktui-callout-${calloutTone}`" role="note" data-test="ktui-callout">
      <div v-if="node.title" class="ktui-callout-title">{{ text(node.title) }}</div>
      <MarkdownText :content="text(node.value)" />
    </aside>
    <figure v-else-if="type === 'quote'" class="ktui-quote" data-test="ktui-quote">
      <blockquote><MarkdownText :content="text(node.value)" /></blockquote>
      <figcaption v-if="node.cite" class="ktui-quote-cite">— {{ text(node.cite) }}</figcaption>
    </figure>
    <UiSteps v-else-if="type === 'steps' || type === 'timeline'" :mode="type" :items="listOf(node.items)" :current="num(node.current, null)" :display="display" />
    <UiProgress v-else-if="type === 'progress'" :value="num(node.value, 0)" :max="num(node.max, 100)" :label="node.label ? text(node.label) : ''" :tone="node.tone || 'info'" :variant="node.style || 'bar'" />
    <UiTreeList v-else-if="type === 'tree'" :items="listOf(node.items)" :open="node.open === undefined ? true : flagValue(node.open)" :display="display" :toggled="uiOpen" @toggle="(key, value) => setUi({ open: { ...uiOpen, [key]: value } })" />
    <dl v-else-if="type === 'kv'" class="ktui-kv">
      <template v-for="(field, i) in listOf(node.fields)" :key="i">
        <dt>{{ display(field?.label) }}</dt>
        <dd>{{ display(field?.value) }}</dd>
      </template>
    </dl>
    <component :is="flag(node.ordered) ? 'ol' : 'ul'" v-else-if="type === 'list'" class="ktui-list">
      <li v-for="(item, i) in listOf(node.items)" :key="i">{{ display(item) }}</li>
    </component>
    <UiTable v-else-if="type === 'table'" :columns="columns" :rows="listOf(node.rows)" :sortable="flagValue(node.sortable)" :filter="flagValue(node.filter)" :display="display" :ui-state="ui" @ui="setUi" />
    <img v-else-if="type === 'image' && imageSrc" class="ktui-image" :src="imageSrc" :alt="text(node.alt || '')" :style="node.width ? { maxWidth: `${node.width}px` } : {}" />
    <div v-else-if="type === 'image'" class="ktui-note">image not shown: {{ text(node.alt || "unsupported source") }}</div>
    <pre v-else-if="type === 'code'" class="ktui-code"><code>{{ text(node.value) }}</code></pre>

    <UiChartSpecial v-else-if="type === 'chart' && SPECIAL_CHARTS.has(node.kind)" :kind="node.kind" :labels="listOf(node.labels)" :series="seriesOf(node.series)" :title="node.title ? text(node.title) : ''" :height="num(node.height, 240)" :min="num(node.min, null)" :max="num(node.max, null)" />
    <UiChart v-else-if="type === 'chart'" :kind="node.kind" :labels="listOf(node.labels)" :series="seriesOf(node.series)" :title="node.title ? text(node.title) : ''" :height="num(node.height, 200)" />
    <UiDiagram v-else-if="type === 'diagram'" :source="text(node.source)" :title="node.title ? text(node.title) : ''" />
    <UiExtra v-else-if="EXTRA_TYPES.has(type)" :node="node" :scope="scope" :path="path" />

    <fieldset v-else-if="type === 'radio'" class="ktui-radios" :disabled="ctx.disabled">
      <legend v-if="node.label" class="ktui-label">{{ text(node.label) }}</legend>
      <label v-for="(opt, i) in optionsOf(node.options)" :key="i">
        <input v-model="field" type="radio" :name="group" :value="opt.value" /> {{ opt.label }}
      </label>
    </fieldset>
    <label v-else-if="isInput" class="ktui-field" :class="`ktui-field-${type}`">
      <span v-if="node.label" class="ktui-label">{{ text(node.label) }}</span>
      <input v-if="type === 'number'" type="number" :value="numberValue" :min="num(node.min)" :max="num(node.max)"
        :step="num(node.step, 'any')" :disabled="ctx.disabled" @input="set($event.target.value === '' ? null : $event.target.valueAsNumber)" />
      <span v-else-if="type === 'slider'" class="ktui-slider">
        <input type="range" :value="numberValue ?? num(node.min, 0)" :min="num(node.min, 0)" :max="num(node.max, 100)"
          :step="num(node.step, 1)" :disabled="ctx.disabled" @input="set($event.target.valueAsNumber)" />
        <output class="ktui-slider-value">{{ display(bound) }}</output>
      </span>
      <textarea v-else-if="type === 'text_input' && flag(node.multiline)" v-model="field" :placeholder="text(node.placeholder || '')" :disabled="ctx.disabled" rows="3" />
      <input v-else-if="type === 'text_input'" v-model="field" type="text" :placeholder="text(node.placeholder || '')" :disabled="ctx.disabled" />
      <select v-else-if="type === 'select'" v-model="field" :disabled="ctx.disabled">
        <option v-for="(opt, i) in optionsOf(node.options)" :key="i" :value="opt.value">{{ opt.label }}</option>
      </select>
      <input v-else-if="type === 'date'" v-model="field" type="date" :disabled="ctx.disabled" />
      <input v-else v-model="field" type="checkbox" :role="type === 'toggle' ? 'switch' : undefined" :disabled="ctx.disabled" />
    </label>

    <span v-else-if="type === 'button'" class="ktui-button-wrap" :title="sayBlocked || undefined">
      <button type="button" :class="buttonType" :disabled="ctx.disabled || flagValue(node.disabled) || Boolean(sayBlocked)" data-test="ktui-button" @click="press">{{ text(node.label) }}</button>
    </span>
    <form v-else-if="type === 'form'" class="ktui-form" @submit.prevent="submit">
      <UiNode v-for="(child, i) in children" :key="i" :node="child" :scope="scope" :path="`${path}.children[${i}]`" />
      <div>
        <button class="primary" type="submit" :disabled="ctx.disabled || Boolean(sayBlocked)" :title="sayBlocked || undefined" data-test="ktui-submit">{{ text(node.submit || "Submit") }}</button>
      </div>
    </form>

    <template v-else-if="type === 'each'">
      <div v-if="each.error" class="ktui-note" :title="each.error">⚠ {{ each.error }}</div>
      <UiNode v-for="(item, i) in each.items" :key="i" :node="node.child" :scope="{ ...scope, [node.as || 'item']: item, index: i }" :path="`${path}.child[${i}]`" />
    </template>
    <div v-else class="ktui-note">unsupported component: {{ type }}</div>
  </template>
</template>

<script setup>
import { computed, useId } from "vue"

import MarkdownText from "../components/MarkdownText.vue"
import { useKtUi } from "./context.js"
import { evaluate, toDisplay, truthy } from "./expr.js"
import { boundNames, eachItems, isVisible, normalizeOptions, resolve, resolveDeep, resolveText, safeImageSrc, tableColumns } from "./runtime.js"
import UiChart from "./UiChart.vue"
import UiChartSpecial from "./UiChartSpecial.vue"
import UiDiagram from "./UiDiagram.vue"
import UiExtra from "./UiExtra.vue"
import UiProgress from "./UiProgress.vue"
import UiSparkline from "./UiSparkline.vue"
import UiSteps from "./UiSteps.vue"
import UiTable from "./UiTable.vue"
import UiTreeList from "./UiTreeList.vue"

defineOptions({ name: "UiNode" })

const props = defineProps({
  node: { type: Object, required: true },
  scope: { type: Object, required: true },
  // Where this node sits in the spec; the key of its UI-only state.
  path: { type: String, default: "root" },
})

const INPUTS = new Set(["number", "slider", "text_input", "select", "radio", "toggle", "checkbox", "date"])
const EXTRA_TYPES = new Set(["html", "math", "link", "icon", "gallery", "compare", "copy", "timer", "quiz", "rating"])
const SPECIAL_CHARTS = new Set(["radar", "heatmap", "gauge"])
const CALLOUT_TONES = new Set(["neutral", "info", "tip", "success", "warning", "danger"])

const ctx = useKtUi()
const group = useId()

const type = computed(() => props.node?.type)
const visible = computed(() => !!props.node && typeof props.node === "object" && isVisible(props.node, props.scope))
const children = computed(() => (Array.isArray(props.node.children) ? props.node.children : []))
const isInput = computed(() => INPUTS.has(type.value))
const bound = computed(() => (typeof props.node.bind === "string" ? (props.scope[props.node.bind] ?? null) : null))
const field = computed({ get: () => bound.value, set })
const numberValue = computed(() => (typeof bound.value === "number" ? bound.value : null))
const columns = computed(() => tableColumns(valueOf(props.node.columns)))
const each = computed(() => (type.value === "each" ? eachItems(props.node, props.scope) : { items: [], error: "" }))
const imageSrc = computed(() => safeImageSrc(valueOf(props.node.src)))
const headingLevel = computed(() => {
  const level = num(props.node.level, 2)
  return Math.min(4, Math.max(1, Math.round(level)))
})
const gridColumns = computed(() => Math.min(12, Math.max(1, Math.round(num(props.node.columns, 2)))))
const sayBlocked = computed(() => (typeof props.node.message === "string" ? ctx.sayBlocked || "" : ""))
const calloutTone = computed(() => (CALLOUT_TONES.has(props.node.tone) ? props.node.tone : "info"))
const ui = computed(() => ctx.uiState?.(props.path) || {})
const tabs = computed(() => children.value.map((tab, i) => ({ tab, i })).filter(({ tab }) => isShown(tab)))
const activeTab = computed(() => tabs.value.find(({ i }) => i === ui.value.tab)?.i ?? tabs.value[0]?.i)
const uiOpen = computed(() => (ui.value.open && typeof ui.value.open === "object" ? ui.value.open : {}))
const accordionOpen = computed(() => (typeof ui.value.open === "boolean" ? ui.value.open : flagValue(props.node.open)))
const buttonType = computed(() => ["primary", "danger"].includes(props.node.style) ? props.node.style : "")

function valueOf(value) {
  return resolve(value, props.scope).value
}

function text(value) {
  return resolveText(value, props.scope)
}

function display(value) {
  return typeof value === "string" ? text(value) : toDisplay(value)
}

function listOf(value) {
  const out = valueOf(value)
  return Array.isArray(out) ? out : []
}

function optionsOf(value) {
  return normalizeOptions(listOf(value))
}

function seriesOf(value) {
  return listOf(value).map((s) => (s && typeof s === "object" ? { name: display(s.name ?? ""), data: Array.isArray(valueOf(s.data)) ? valueOf(s.data) : [] } : { name: "", data: [] }))
}

function num(value, fallback) {
  const out = valueOf(value)
  return typeof out === "number" && Number.isFinite(out) ? out : fallback
}

function flag(value) {
  return value === true
}

function flagValue(value) {
  if (value === undefined) return false
  const { value: out, error } = resolve(value, props.scope)
  return !error && truthy(out)
}

function setUi(patch) {
  ctx.setUiState?.(props.path, patch)
}

function onAccordionToggle(event) {
  const open = Boolean(event?.target?.open)
  if (open !== accordionOpen.value) setUi({ open })
}

function isShown(node) {
  return node && typeof node === "object" && isVisible(node, props.scope)
}

function set(value) {
  if (typeof props.node.bind === "string") ctx.setVar(props.node.bind, value)
}

function press() {
  const node = props.node
  if (node.set && typeof node.set === "object") {
    const updates = {}
    for (const [key, expr] of Object.entries(node.set)) {
      try {
        updates[key] = evaluate(expr, props.scope)
      } catch {
        // A failed assignment leaves that key unchanged.
      }
    }
    ctx.setVars(updates)
  }
  if (typeof node.message === "string") ctx.say(text(node.message))
  else if (typeof node.send === "string") ctx.send(node.send, resolveDeep(node.data || {}, props.scope))
}

function submit() {
  if (ctx.disabled || sayBlocked.value) return
  if (typeof props.node.message === "string") {
    ctx.say(text(props.node.message))
    return
  }
  const values = {}
  for (const name of boundNames(props.node)) values[name] = props.scope[name] ?? null
  const extra = resolveDeep(props.node.data || {}, props.scope)
  ctx.send(props.node.send, { ...values, ...(extra && typeof extra === "object" ? extra : {}) })
}
</script>
