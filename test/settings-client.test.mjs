import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettingsApi } from '../web/src/api/settings.js'

test('settings requests use KT credential contracts and preserve admin challenges', async t => {
  let token = ''
  const api = createSettingsApi(() => token)
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { headers, body }) => {
    assert.equal(url, '/api/settings/keys')
    assert.deepEqual(JSON.parse(body), { provider: 'demo', key: 'test-key' })
    if (!headers['X-Admin-Token']) {
      return Response.json({ detail: { error: 'admin_required' } }, { status: 401 })
    }
    assert.equal(headers['X-Admin-Token'], 'test-admin')
    return Response.json({ status: 'saved' })
  })
  await assert.rejects(api.saveKey('demo', 'test-key'), { auth: 'admin', status: 401 })
  assert.equal(fetch.mock.callCount(), 1)
  token = 'test-admin'
  assert.deepEqual(await api.saveKey('demo', 'test-key'), { status: 'saved' })
})

test('model discovery uses forced refresh and Antigravity uses its host route', async t => {
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url, { method }) => {
    assert.equal(method, 'POST')
    urls.push(url)
    return Response.json({ models: [] })
  })
  const api = createSettingsApi(() => '')
  await api.discover('custom provider', true)
  await api.discover('google-antigravity', true)
  assert.deepEqual(urls, ['/api/workbench/settings/backends/custom%20provider/models?refresh=true', '/api/settings/antigravity-models'])
})

test('a missing Workbench discovery route uses KT on open and refresh and hides Creature overrides', async t => {
  const urls = []
  const internal = 'workbench-0123456789abcdefabcd'
  const models = [
    { id: 'known', has_preset: true, preset_choices: [internal, 'workbench-custom'] },
    { id: 'shipped', has_preset: true, preset: { name: internal } },
    { id: 'new/id', max_output: 4000, has_preset: true, preset: { name: internal, temperature: 0.1 } },
  ]
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    urls.push(url)
    assert.equal(headers['X-Admin-Token'], 'test-admin')
    return url.startsWith('/api/workbench')
      ? Response.json({ detail: 'Not Found' }, { status: 404 })
      : Response.json({ models })
  })
  const api = createSettingsApi(() => 'test-admin')
  const presets = [{ name: 'workbench-custom', model: 'known' }, { name: 'canonical', model: 'shipped' }]
  const result = await api.discover('codex', false, presets)
  assert.deepEqual(result.models[0].preset_choices, ['workbench-custom'])
  assert.deepEqual(result.models[1].preset_choices, ['canonical'])
  assert.equal(result.models[2].has_preset, false)
  assert.equal(result.models[2].createNamedPreset, true)
  assert.equal(result.models[2].preset.name, 'new-id')
  assert.equal(result.models[2].preset.max_output, 4000)
  assert.equal(result.models[2].preset.temperature, undefined)
  assert.deepEqual(await api.discover('codex', true, presets), result)
  assert.deepEqual(urls, ['/api/workbench/settings/backends/codex/models', '/api/settings/backends/codex/models',
    '/api/settings/backends/codex/models?refresh=true'])
})

test('a provider-specific 404 is reported directly', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ detail: 'Unknown provider: gone' }, { status: 404 }))
  await assert.rejects(createSettingsApi(() => '').discover('gone'), /Unknown provider: gone/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('Codex login reads split device-code events and an unterminated completion line', async t => {
  const chunks = [
    '{"event":"ping"}\n{"event":"device_',
    'code","user_code":"TEST"}\n{"event":"completed"}',
  ]
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(url, '/api/settings/codex-login-stream')
    assert.ok(signal)
    return new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
        controller.close()
      },
    }))
  })
  const api = createSettingsApi(() => '')
  const events = []
  await api.codexLogin(new AbortController().signal, event => events.push(event))
  assert.deepEqual(events, [{ event: 'ping' }, { event: 'device_code', user_code: 'TEST' }, { event: 'completed' }])
})
