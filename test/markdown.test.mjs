import assert from 'node:assert/strict'
import test from 'node:test'
import { renderMarkdown } from '../web/src/markdown.js'

test('renders Chinese replies, fenced commands and tables while escaping executable HTML', () => {
  const html = renderMarkdown('结果是 **147573952589676412928**。\n\n```text\nC:\\Projects\\Workbench\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |')
  assert.match(html, /<strong>147573952589676412928<\/strong>/)
  assert.match(html, /<pre><code class="language-text">C:\\Projects\\Workbench/)
  assert.match(html, /<table>/)
  const unsafe = renderMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n<img src=x onerror=alert(1)>')
  assert.doesNotMatch(unsafe, /<script|<img|href="javascript:/)
  assert.match(unsafe, /&lt;script&gt;/)
})

test('highlights fenced code blocks in registered languages and leaves the rest plain', () => {
  const html = renderMarkdown('```json\n{"a": 1}\n```\n\n```py\ndef main():\n    print(1)\n```\n\n```text\nplain\n```')
  assert.match(html, /<pre class="hljs"><code><span class="hljs-punctuation">\{<\/span><span class="hljs-attr">&quot;a&quot;<\/span>/)
  assert.match(html, /<pre class="hljs"><code><span class="hljs-keyword">def<\/span>/)
  assert.match(html, /<pre><code class="language-text">plain/)
})

test('opts assistant images into keyboard-accessible previews and keeps linked images navigable', () => {
  const image = '![A "quote"](/api/sessions/team/artifacts/photo.png)'
  assert.doesNotMatch(renderMarkdown(image), /<button/)
  assert.match(renderMarkdown(image, true), /<button type="button" class="markdown-image-preview" aria-label="Preview A &quot;quote&quot;"><img/)
  assert.doesNotMatch(renderMarkdown(`[${image}](/album)`, true), /<button/)
  assert.doesNotMatch(renderMarkdown('![Picture](javascript:alert(1))', true), /<button|<img/)
})
