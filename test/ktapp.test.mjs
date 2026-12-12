import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { requestAppDocument } from '../web/src/api/kt.js'
import { createAppBridge, INTERACTION_WINDOW_MS } from '../web/src/ktui/appBridge.js'
import { buildSrcdoc, cleanHosts, readTheme } from '../web/src/ktui/appDocument.js'
import { applyWidgetFrame } from '../web/src/stores/chatWidgets.js'

test('app documents are restricted to KT artifacts matching the requested version', async t => {
  const html = '<p>Test</p>'
  const sha = createHash('sha256').update(html).digest('hex')
  const url = `/api/sessions/session_1/artifacts/apps/docs/${sha}.html`
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(html))
  for (const bad of [`https://example.org${url}`, url.replace('session_1', '%2e%2e'), url + '?other', '/api/settings/keys']) {
    await assert.rejects(requestAppDocument(bad, sha), /Invalid/)
  }
  await assert.rejects(requestAppDocument(url, 'a'.repeat(64)), /Invalid/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(await requestAppDocument(url, sha), html)
  if (globalThis.crypto?.subtle) {
    fetch.mock.mockImplementation(async () => new Response('different'))
    await assert.rejects(requestAppDocument(url, sha), /saved version/)
  }
})

test('the sandbox policy and escaped bootstrap precede any app markup', () => {
  const hosts = ['cdn.example.com', '*.example.com', 'https://bad.test', 'cdn.example.com', 'bad.test; connect-src *']
  assert.deepEqual(cleanHosts(hosts), ['cdn.example.com'])
  const html = '<h1>App</h1>'
  const srcdoc = buildSrcdoc({ html, hosts, init: { data: '</script><script>unexpected()' }, theme: readTheme() })
  assert.ok(srcdoc.startsWith('<meta http-equiv="Content-Security-Policy"'))
  assert.ok(srcdoc.endsWith(html))
  assert.ok(srcdoc.includes("connect-src 'none'"))
  assert.ok(srcdoc.includes("form-action 'none'"))
  assert.equal(srcdoc.includes('</script><script>unexpected()'), false)
})

function appFixture({ standalone = false } = {}) {
  const calls = []
  const replies = []
  const frame = { contentWindow: { postMessage: message => replies.push(message) } }
  const widget = { awaiting: false }
  const host = {
    send: (...args) => calls.push(args),
    setState: patch => calls.push(['state', patch]),
  }
  let now = 0
  const bridge = createAppBridge({
    getFrame: () => frame, getWidget: () => widget, getInit: () => ({ widgetId: 'w' }),
    host: standalone ? null : host, now: () => now, openLink: url => calls.push(['link', url]),
  })
  function request(method, params = {}, source = frame.contentWindow) {
    return bridge.handleMessage({ source, data: { jsonrpc: '2.0', id: 2, method, params } })
  }
  return { bridge, request, widget, calls, replies, expire() { now += INTERACTION_WINDOW_MS + 1 } }
}

test('the app bridge is scoped to one frame, and sends require user interaction', () => {
  const { request, widget, bridge, calls, replies, expire } = appFixture()
  assert.equal(request('ui/initialize', {}, {}), false)
  request('ui/initialize')
  assert.deepEqual(replies.at(-1).result, { widgetId: 'w' })
  request('kt/send', { name: 'automatic' })
  assert.ok(replies.at(-1).error)
  request('kt/openLink', { url: 'https://example.org' })
  request('kt/state.set', { patch: { slider: 4 } })
  bridge.noteInteraction()
  request('kt/send', { name: '__error__' })
  request('kt/send', { name: 'choose', data: { n: 4 } })
  request('kt/openLink', { url: 'javascript:alert(1)' })
  request('kt/openLink', { url: 'https://example.org' })
  expire()
  request('kt/send', { name: 'late' })
  widget.closed = true
  bridge.noteInteraction()
  request('kt/send', { name: 'closed' })
  request('kt/state.set', { patch: { slider: 8 } })
  assert.deepEqual(calls, [
    ['state', { slider: 4 }], ['choose', { n: 4 }, 'app'], ['link', 'https://example.org'],
  ])
})

test('inline HTML is isolated from the agent and app errors only reach waiting tools', () => {
  const inline = appFixture({ standalone: true })
  inline.bridge.noteInteraction()
  inline.request('kt/send', { name: 'choose' })
  inline.request('kt/state.set', { patch: { key: 'value' } })
  assert.deepEqual(inline.calls, [])
  const app = appFixture()
  app.request('kt/error', { message: 'A' })
  app.widget.awaiting = true
  app.request('kt/error', { message: 'B', line: 7 })
  assert.deepEqual(app.calls, [['__error__', { message: 'B', line: 7 }, 'app']])
})

test('show_app restores a stored document and applies live patches to the same widget', () => {
  const messages = []
  const spec = { document_url: '/api/sessions/team/artifacts/apps/docs/demo.html', data: { n: 1 } }
  const row = applyWidgetFrame(messages, {
    type: 'widget', widget_id: 'w', event_id: 27, surface: 'canvas', renderer: 'kt.app', title: 'Planner', spec,
  }, 10, { history: true })
  applyWidgetFrame(messages, { type: 'widget_state', widget_id: 'w', event_id: 28, state: { tab: 1 } }, 12)
  applyWidgetFrame(messages, { type: 'widget', update_target: 'w', payload: {
    spec: { ...spec, data: { n: 2 } }, state: { extra: 3 }, awaiting: true,
  } }, 13)
  assert.equal(messages.length, 1)
  assert.equal(row.renderer, 'kt.app')
  assert.equal(row.spec.data.n, 2)
  assert.deepEqual(row.state, { tab: 1, extra: 3 })
  assert.equal(row.awaiting, true)
  applyWidgetFrame(messages, { type: 'widget_close', event_id: 'w' }, 14)
  assert.equal(row.awaiting, false)
  assert.equal(row.closed, true)
})
