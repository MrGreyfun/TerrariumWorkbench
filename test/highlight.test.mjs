import assert from 'node:assert/strict'
import test from 'node:test'
import { canHighlight, highlight } from '../web/src/highlight.js'

test('colors JSON keys, strings, numbers and literals', () => {
  const html = highlight('{"code": "print(1)", "ok": true, "n": 1.5, "none": null}', 'json')
  assert.match(html, /<span class="hljs-attr">&quot;code&quot;<\/span>/)
  assert.match(html, /<span class="hljs-string">&quot;print\(1\)&quot;<\/span>/)
  assert.match(html, /<span class="hljs-literal"><span class="hljs-keyword">true<\/span><\/span>/)
  assert.match(html, /<span class="hljs-number">1\.5<\/span>/)
  assert.match(html, /<span class="hljs-literal"><span class="hljs-keyword">null<\/span><\/span>/)
})

test('escapes code that is not highlighted and code inside highlighted strings', () => {
  const payload = '{"html": "<img src=x onerror=alert(1)>"}'
  assert.equal(highlight('<script>alert(1)</script>', 'text'), '&lt;script&gt;alert(1)&lt;/script&gt;')
  assert.match(highlight(payload, 'json'), /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.doesNotMatch(highlight(payload, 'json'), /<img/)
})

test('recognizes aliases and keeps truncated or unregistered input readable', () => {
  assert.equal(canHighlight('py'), true)
  assert.equal(canHighlight('text'), false)
  assert.equal(canHighlight(''), false)
  assert.match(highlight('{"code": "print(1)', 'json'), /<span class="hljs-string">&quot;print\(1\)<\/span>/)
  assert.match(highlight('{"a": 1}…', 'json'), /<span class="hljs-punctuation">}<\/span>…$/)
})
