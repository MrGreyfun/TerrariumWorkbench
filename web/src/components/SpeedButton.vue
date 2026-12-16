<script setup>
import UiIcon from './UiIcon.vue'
defineProps({ fast: Boolean, compact: Boolean })
</script>

<template>
  <button type="button" class="speed-button" :class="{ compact }" :aria-pressed="fast"
    :aria-label="compact ? 'Fast mode' : 'Default speed'" :title="fast ? 'Disable fast mode' : 'Enable fast mode'">
    <UiIcon name="bolt" />
    <template v-if="!compact">{{ fast ? 'fast' : 'normal' }}</template>
  </button>
</template>

<style scoped>
button.speed-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: var(--muted); transition: color .15s, background .15s; }
button.speed-button.compact { position: absolute; top: 0; left: 0; width: 32px; height: 32px; padding: 0; border: none; background: transparent; border-radius: 9px; }
.speed-button .ui-icon { width: 17px; height: 17px; }
button.speed-button:hover:not(:disabled) { background: #e9edee; }
button.speed-button[aria-pressed=true] { color: #1384af; }
.speed-button[aria-pressed=true] .ui-icon { fill: currentColor; }
button.speed-button[aria-pressed=true]:hover:not(:disabled) { background: #e1f3fc; }
</style>
