import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import powershell from 'highlight.js/lib/languages/powershell'
import python from 'highlight.js/lib/languages/python'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

// Only the languages the workbench shows: tool payloads, shell commands and the code assistants reply with.
const LANGUAGES = { bash, css, diff, javascript, json, powershell, python, sql, typescript, xml, yaml }
for (const [name, language] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, language)

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' }
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ESCAPES[character])

/** Whether code tagged with this language gets colors; aliases such as `py` and `sh` count. */
export const canHighlight = language => Boolean(hljs.getLanguage(language))

/** Highlighted, HTML-safe markup for one block of code; an unregistered language comes back escaped and uncolored. */
export function highlight(code, language) {
  const text = String(code ?? '')
  if (!canHighlight(language)) return escapeHtml(text)
  try {
    // Tool payloads are cut short and often are not strict JSON, so an illegal lexeme must not abort the block.
    return hljs.highlight(text, { language, ignoreIllegals: true }).value
  } catch {
    return escapeHtml(text)
  }
}
