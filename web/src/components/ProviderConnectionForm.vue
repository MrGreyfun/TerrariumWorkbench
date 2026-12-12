<script setup>
import { computed } from 'vue'

const props = defineProps({ editor: Object, types: Array, tools: Array, labels: Object, busy: Boolean })
const emit = defineEmits(['save', 'cancel'])
const type = computed(() => props.types.find(row => row.name === props.editor.backend_type))
const urls = { openai: 'https://example.com/v1', anthropic: 'https://example.com', codex: 'https://example.com/v1' }
const qwenRegions = ['cn-beijing', 'ap-southeast-1', 'cn-hongkong', 'ap-northeast-1', 'eu-central-1', 'us-east-1']
</script>

<template>
  <form class="form-stack" @submit.prevent="emit('save')">
    <h4 v-if="editor.existing">Edit connection</h4>
    <label>Name<input v-model="editor.name" :readonly="editor.existing" required /></label>
    <label>API protocol
      <select v-model="editor.backend_type" :disabled="editor.qwenPreset || busy" required>
        <option v-for="item in types" :key="item.name" :value="item.name">{{ labels[item.name] || item.display_name || item.name }}</option>
      </select>
    </label>
    <template v-if="editor.qwenPreset">
      <label>Qwen region
        <select v-model="editor.qwenRegion">
          <option v-for="region in qwenRegions" :key="region">{{ region }}</option>
        </select>
      </label>
      <label v-if="editor.qwenRegion !== 'us-east-1'">Model Studio workspace<input v-model.trim="editor.qwenWorkspace" required /></label>
    </template>
    <label v-else-if="urls[editor.backend_type] || type?.source === 'package'">
      Base URL
      <input v-model="editor.base_url" :placeholder="urls[editor.backend_type]" />
      <span v-if="editor.backend_type === 'codex'">Leave blank for Codex sign-in, or enter the URL for an API-key endpoint.</span>
    </label>
    <details class="global-settings-advanced">
      <summary>Advanced connection settings</summary>
      <label>API key environment variable<input v-model="editor.api_key_env" spellcheck="false" /></label>
      <label>Compatibility identity<input v-model="editor.provider_name" spellcheck="false" /></label>
      <fieldset v-if="tools.length">
        <legend>Provider-native tools</legend>
        <label v-for="tool in tools" :key="tool.name" class="check-field">
          <input v-model="editor.provider_native_tools" type="checkbox" :value="tool.name" />{{ tool.name }}
        </label>
      </fieldset>
    </details>
    <div class="global-settings-actions">
      <button type="submit" class="primary" :disabled="busy">Save provider</button>
      <button type="button" :disabled="busy" @click="emit('cancel')">Cancel</button>
    </div>
  </form>
</template>
