<script setup>
import { computed, useId } from 'vue'
import { cardActions, progressPercent, promptResult, selectedOptions } from '../stores/promptCard.js'
import MarkdownText from './MarkdownText.vue'
import UiIcon from './UiIcon.vue'

const props = defineProps({ prompt: { type: Object, required: true }, reply: Function, disabled: Boolean })
const group = useId()
const answer = computed({ get: () => props.prompt.answer || '', set: text => { props.prompt.answer = text } })
const waiting = computed(() => props.prompt.state === 'pending' && Boolean(props.reply))
const spec = computed(() => props.prompt.spec || {})
const card = computed(() => props.prompt.kind === 'card')
const askText = computed(() => props.prompt.kind === 'ask_text')
const confirm = computed(() => props.prompt.kind === 'confirm')
const selection = computed(() => props.prompt.kind === 'selection')
const notification = computed(() => props.prompt.kind === 'notification')
const progress = computed(() => props.prompt.kind === 'progress')
const percent = computed(() => progressPercent(spec.value))
const labels = { ask_text: 'Input requested', card: 'Card', confirm: 'Confirmation required', selection: 'Choose options', notification: 'Notification', progress: 'Progress' }
const title = computed(() => (progress.value ? spec.value.label : spec.value.title) || labels[props.prompt.kind])
const selected = computed({
  get: () => selectedOptions(spec.value, props.prompt.selection),
  set: value => { props.prompt.selection = value },
})
const actions = computed(() => {
  if (confirm.value) return spec.value.options
  if (notification.value) return spec.value.action ? [spec.value.action] : []
  return spec.value.actions
})
const layout = computed(() => cardActions(actions.value))
const stacked = computed(() => layout.value.stacked)
const items = computed(() => layout.value.items)
// Once resolved, the card keeps the choice on its own line and the state that ended it otherwise.
const result = computed(() => promptResult(props.prompt))
const outcome = computed(() => result.value.status)
const chosen = computed(() => result.value.choice)
const chosenTitle = computed(() => (chosen.value.length > 48 ? chosen.value : undefined))

function send(actionId, values) {
  if (waiting.value && !props.disabled) props.reply(props.prompt.eventId, actionId, values)
}

function submit() {
  if (answer.value.trim()) send('submit', { text: answer.value })
}

function onKey(event) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  submit()
}

</script>

<template>
  <section class="prompt-card" :class="[prompt.kind, { waiting }]" :aria-label="title" :data-level="notification ? spec.level : undefined">
    <header>
      <UiIcon :name="askText ? 'user' : 'prompt'" />
      <strong>{{ title }}</strong>
      <span v-if="progress && percent != null" class="prompt-percent">{{ percent }}%</span>
    </header>
    <MarkdownText v-if="card && spec.body" :content="spec.body" />
    <p v-else-if="spec.prompt" class="prompt-text">{{ spec.prompt }}</p>
    <p v-else-if="notification && (spec.text || spec.message)" class="prompt-text">{{ spec.text || spec.message }}</p>
    <progress v-if="progress" class="prompt-progress" :value="percent" max="100" :aria-label="title" />
    <pre v-if="confirm && spec.detail" class="prompt-detail">{{ spec.detail }}</pre>
    <dl v-if="spec.fields?.length" class="prompt-fields">
      <div v-for="field in spec.fields" :key="field.label" :class="{ inline: field.inline }">
        <dt>{{ field.label }}</dt><dd>{{ field.value }}</dd>
      </div>
    </dl>
    <p v-if="spec.footer" class="prompt-footer">{{ spec.footer }}</p>
    <p v-if="card && spec.subtitle" class="prompt-subtitle">{{ spec.subtitle }}</p>
    <p v-if="chosen" class="prompt-choice" :title="chosenTitle"><UiIcon name="check" /><span>{{ chosen }}</span></p>
    <p v-else-if="outcome" class="prompt-outcome" role="status">{{ outcome }}</p>
    <div v-if="waiting && askText" class="prompt-answer">
      <textarea
        v-if="spec.multiline" v-model="answer" rows="3" :placeholder="spec.placeholder || 'Type your reply…'"
        :aria-label="spec.prompt || 'Your reply'" :disabled="disabled" @keydown="onKey"
      />
      <input
        v-else v-model="answer" type="text" :placeholder="spec.placeholder || 'Type your reply…'"
        :aria-label="spec.prompt || 'Your reply'" :disabled="disabled" @keydown="onKey"
      >
      <button type="button" class="primary" :disabled="disabled || !answer.trim()" @click="submit">Send</button>
      <button type="button" :disabled="disabled" @click="send('cancel', {})">Cancel</button>
    </div>
    <template v-else-if="waiting && selection">
      <fieldset class="prompt-options" :disabled="disabled">
        <legend class="visually-hidden">{{ spec.prompt || title }}</legend>
        <label v-for="option in spec.options || []" :key="option.id">
          <input v-if="spec.multi" v-model="selected" type="checkbox" :value="option.id">
          <input v-else v-model="selected" type="radio" :name="group" :value="option.id">
          <span>{{ option.label || option.id }}<small v-if="option.description">{{ option.description }}</small></span>
        </label>
      </fieldset>
      <div class="prompt-actions">
        <button type="button" class="primary" :disabled="disabled || !selected.length" @click="send('submit', { selected })">Submit</button>
        <button type="button" :disabled="disabled" @click="send('cancel', {})">Cancel</button>
      </div>
    </template>
    <div v-else-if="waiting && items.length" class="prompt-actions" :class="{ stacked }">
      <template v-for="item in items" :key="item.id">
        <a
          v-if="card && item.style === 'link'" :href="item.url" target="_blank" rel="noopener noreferrer" class="prompt-link"
          :title="stacked ? item.title : undefined"
        >
          <span v-if="stacked" class="prompt-index" aria-hidden="true">{{ item.index }}</span><span class="prompt-label">{{ item.label }}</span>
        </a>
        <button
          v-else type="button" :class="{ primary: item.style === 'primary', danger: item.style === 'danger' }"
          :title="stacked ? item.title : undefined" :disabled="disabled" @click="send(item.id, {})"
        >
          <span v-if="stacked" class="prompt-index" aria-hidden="true">{{ item.index }}</span><span class="prompt-label">{{ item.label }}</span>
        </button>
      </template>
    </div>
  </section>
</template>
