<!-- Adapted from KohakuTerrarium for Workbench native controls, media and links. -->
<template>
  <!-- kt.ui media, link and widget components: html, math, link, icon, gallery, compare, copy, timer, quiz, rating. -->
  <div v-if="type === 'html'" class="ktui-html" data-test="ktui-html">
    <AppFrame v-if="node.source && !ctx.streaming" :html="node.source" :path="path" :title="text(node.title || 'HTML preview')" :fixed-height="num(node.height, null)" />
    <div v-else class="ktui-note">{{ ctx.streaming ? 'Rendering…' : 'Empty HTML block' }}</div>
  </div>
  <UiMath v-else-if="type === 'math'" :value="String(node.value ?? '')" :display="flagValue(node.display)" />
  <span v-else-if="type === 'link'" class="ktui-link-wrap">
    <button v-if="node.style === 'button'" type="button" :disabled="!linkOk" @click="openLink">{{ linkLabel }} ↗</button>
    <a v-else class="ktui-link" :class="{ 'ktui-link-off': !linkOk }" :href="linkOk ? href : undefined" rel="noopener noreferrer" @click.prevent="openLink">{{ linkLabel }} ↗</a>
  </span>
  <span v-else-if="type === 'icon'" class="ktui-icon" :class="[`ktui-icon-${node.size || 'md'}`, `ktui-tone-${node.tone || 'neutral'}`]" data-test="ktui-icon">
    <span :aria-label="node.label ? undefined : node.name" :role="node.label ? undefined : 'img'">{{ icons[node.name] || '?' }}</span>
    <span v-if="node.label">{{ text(node.label) }}</span>
  </span>
  <div v-else-if="type === 'gallery'" class="ktui-gallery" :style="{ gridTemplateColumns: `repeat(${galleryColumns}, minmax(0, 1fr))` }" data-test="ktui-gallery">
    <figure v-for="(img, i) in galleryItems" :key="i" class="ktui-gallery-item">
      <button v-if="img.src" type="button" class="ktui-gallery-open" :title="img.caption || img.alt" @click="preview.open({ url: img.src, name: img.caption || img.alt })"><img :src="img.src" :alt="img.alt" loading="lazy" /></button>
      <div v-else class="ktui-note">{{ img.alt || "image not shown" }}</div>
      <figcaption v-if="img.caption">{{ img.caption }}</figcaption>
    </figure>
    <ImagePreviewDialog ref="preview" />
  </div>
  <div v-else-if="type === 'compare'" class="ktui-compare" data-test="ktui-compare">
    <section v-for="(item, i) in compareItems" :key="i" class="ktui-compare-item">
      <div class="ktui-compare-title">{{ item.title }}</div>
      <ul v-if="item.pros.length" class="ktui-compare-list" aria-label="Pros">
        <li v-for="(p, j) in item.pros" :key="j" class="ktui-compare-pro">✓ {{ p }}</li>
      </ul>
      <ul v-if="item.cons.length" class="ktui-compare-list" aria-label="Cons">
        <li v-for="(c, j) in item.cons" :key="j" class="ktui-compare-con">× {{ c }}</li>
      </ul>
      <div v-if="item.verdict" class="ktui-compare-verdict">{{ item.verdict }}</div>
    </section>
  </div>
  <div v-else-if="type === 'copy'" class="ktui-copy" data-test="ktui-copy">
    <span v-if="node.label" class="ktui-label">{{ text(node.label) }}</span>
    <code class="ktui-copy-value">{{ copyValue }}</code>
    <button type="button" data-test="ktui-copy-button" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button>
  </div>
  <UiTimer v-else-if="type === 'timer'" :mode="node.mode || 'countdown'" :seconds="num(node.seconds, 0)" :label="node.label ? text(node.label) : ''" :autostart="flagValue(node.autostart)" />
  <div v-else-if="type === 'quiz'" class="ktui-quiz" data-test="ktui-quiz">
    <div class="ktui-quiz-question">{{ text(node.question) }}</div>
    <div class="ktui-quiz-options" role="radiogroup">
      <label v-for="(opt, i) in quizOptions" :key="i" class="ktui-quiz-option" :class="optionClass(opt)">
        <input type="radio" :name="groupName" :value="String(opt.value)" :checked="choice === String(opt.value)" :disabled="revealed" @change="choose(opt)" />
        <span>{{ opt.label }}</span>
      </label>
    </div>
    <div class="ktui-quiz-actions">
      <button type="button" v-if="!revealed" class="primary" :disabled="choice === null" data-test="ktui-quiz-check" @click="setUi({ revealed: true })">Check answer</button>
      <template v-else>
        <span class="ktui-quiz-result" :class="isRight ? 'ktui-tone-success' : 'ktui-tone-danger'" data-test="ktui-quiz-result">{{ isRight ? 'Correct' : 'Answer: ' + answerLabel }}</span>
        <button type="button" class="text-button" data-test="ktui-quiz-retry" @click="setUi({ revealed: false, choice: null })">Try again</button>
      </template>
    </div>
    <div v-if="revealed && node.explain" class="ktui-quiz-explain">{{ text(node.explain) }}</div>
  </div>
  <label v-else-if="type === 'rating'" class="ktui-field ktui-field-rating">
    <span v-if="node.label" class="ktui-label">{{ text(node.label) }}</span>
    <span class="ktui-rating" role="radiogroup" data-test="ktui-rating">
      <button v-for="n in ratingMax" :key="n" type="button" class="ktui-star" :class="{ 'ktui-star-on': n <= ratingValue }" role="radio" :aria-checked="n === ratingValue" :aria-label="n + ' out of ' + ratingMax" :disabled="ctx.disabled" @click="ctx.setVar(node.bind, n)">
        {{ n <= ratingValue ? '★' : '☆' }}
      </button>
    </span>
  </label>
</template>

<script setup>
import { computed, defineAsyncComponent, ref, useId } from "vue"
import ImagePreviewDialog from "../components/ImagePreviewDialog.vue"
import AppFrame from "../components/widgets/AppFrame.vue"
import { useKtUi } from "./context.js"
import { toDisplay, truthy } from "./expr.js"
import { normalizeOptions, resolve, resolveText, safeImageSrc } from "./runtime.js"
import UiTimer from "./UiTimer.vue"

const UiMath = defineAsyncComponent(() => import("./UiMath.vue"))
const icons = Object.freeze({
  check: "✓", close: "×", warning: "⚠", info: "ⓘ", error: "⊗", help: "?", star: "★", heart: "♥",
  time: "◷", calendar: "▦", user: "♙", users: "♙♙", settings: "⚙", search: "⚲", link: "↗",
  download: "↓", upload: "↑", document: "▤", folder: "📁", code: "‹/›", chart: "▥", lightning: "ϟ",
  rocket: "🚀", idea: "💡", lock: "🔒", flag: "⚑", location: "⌖", email: "✉", chat: "💬", money: "$",
})
const OUTWARD = /^https?:\/\/[^\s<>"']+$/i
const COPIED_MS = 1500

const props = defineProps({
  node: { type: Object, required: true },
  scope: { type: Object, required: true },
  path: { type: String, default: "root" },
})

const ctx = useKtUi()
const preview = ref()
const groupName = useId()
const copied = ref(false)

const type = computed(() => props.node.type)
const ui = computed(() => ctx.uiState?.(props.path) || {})
const href = computed(() => text(props.node.href))
const linkOk = computed(() => OUTWARD.test(href.value))
const linkLabel = computed(() => (props.node.label ? text(props.node.label) : href.value))
const galleryColumns = computed(() => Math.min(6, Math.max(1, Math.round(num(props.node.columns, 3)))))
const galleryItems = computed(() =>
  listOf(props.node.items).map((item) => {
    const raw = item && typeof item === "object" ? item : { src: item }
    return { src: safeImageSrc(valueOf(raw.src)), alt: shown(raw.alt ?? ""), caption: shown(raw.caption ?? "") }
  }),
)
const compareItems = computed(() =>
  listOf(props.node.items).map((item) => ({
    title: shown(item?.title ?? ""),
    pros: Array.isArray(item?.pros) ? item.pros.map(shown) : [],
    cons: Array.isArray(item?.cons) ? item.cons.map(shown) : [],
    verdict: item?.verdict ? shown(item.verdict) : "",
  })),
)
const copyValue = computed(() => text(props.node.value))
const quizOptions = computed(() => normalizeOptions(listOf(props.node.options)))
const choice = computed(() => (typeof ui.value.choice === "string" ? ui.value.choice : null))
const revealed = computed(() => ui.value.revealed === true && choice.value !== null)
const isRight = computed(() => choice.value === String(props.node.answer))
const answerLabel = computed(() => quizOptions.value.find((o) => String(o.value) === String(props.node.answer))?.label ?? String(props.node.answer))
const ratingMax = computed(() => Math.min(10, Math.max(3, Math.round(num(props.node.max, 5)))))
const ratingValue = computed(() => {
  const value = props.scope[props.node.bind]
  return typeof value === "number" ? Math.round(value) : 0
})

function valueOf(value) {
  return resolve(value, props.scope).value
}

function text(value) {
  return resolveText(value, props.scope)
}

function shown(value) {
  return typeof value === "string" ? text(value) : toDisplay(value)
}

function listOf(value) {
  const out = valueOf(value)
  return Array.isArray(out) ? out : []
}

function num(value, fallback) {
  const out = valueOf(value)
  return typeof out === "number" && Number.isFinite(out) ? out : fallback
}

function flagValue(value) {
  if (value === undefined) return false
  const { value: out, error } = resolve(value, props.scope)
  return !error && truthy(out)
}

function setUi(patch) {
  ctx.setUiState?.(props.path, patch)
}

function choose(opt) {
  setUi({ choice: String(opt.value), revealed: false })
}

function optionClass(opt) {
  if (!revealed.value) return {}
  const value = String(opt.value)
  return { "ktui-quiz-right": value === String(props.node.answer), "ktui-quiz-wrong": value === choice.value && !isRight.value }
}

function openLink() {
  if (linkOk.value && window.confirm("Open this link?\n" + href.value)) {
    window.open(href.value, "_blank", "noopener,noreferrer")
  }
}

async function copy() {
  const value = copyValue.value
  try {
    await globalThis.navigator.clipboard.writeText(value)
  } catch {
    const area = document.createElement("textarea")
    area.value = value
    document.body.appendChild(area)
    area.select()
    document.execCommand?.("copy")
    area.remove()
  }
  copied.value = true
  setTimeout(() => (copied.value = false), COPIED_MS)
}
</script>
