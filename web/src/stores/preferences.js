import { reactive, watch } from 'vue'

const storageKey = 'terrarium-workbench.preferences'
const defaults = { chatTextSize: 14, collapseTools: true, notifyComplete: false, notifyInput: false }
let saved
try { saved = JSON.parse(globalThis.localStorage?.getItem(storageKey) || '{}') } catch { saved = {} }

export const preferences = reactive({
  chatTextSize: [12, 14, 16, 18].includes(saved?.chatTextSize) ? saved.chatTextSize : defaults.chatTextSize,
  collapseTools: typeof saved?.collapseTools === 'boolean' ? saved.collapseTools : defaults.collapseTools,
  notifyComplete: saved?.notifyComplete === true,
  notifyInput: saved?.notifyInput === true,
})

watch(preferences, values => {
  try { globalThis.localStorage?.setItem(storageKey, JSON.stringify(values)) } catch { /* preferences still apply for this tab */ }
})
