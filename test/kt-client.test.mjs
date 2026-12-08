import assert from 'node:assert/strict'
import test from 'node:test'
import { request, saveModelSettings, selectPath } from '../web/src/api/kt.js'

test('the client surfaces a KT validation failure', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: [{ msg: 'Enter a working directory' }] }, { status: 422 }),
  )
  await assert.rejects(request('/api/workbench/start'), /Enter a working directory/)
})

test('the path chooser explains how to recover when an older backend has no route', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: 'Not Found' }, { status: 404 }),
  )
  await assert.rejects(selectPath('file'), /Restart the Workbench backend/)
})

const settingsPath = '/api/workbench/sessions/s/creatures/c/settings'

test('older settings routes save reasoning changes using the latest saved configuration', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method, options.body && JSON.parse(options.body)])
    if (options.method === 'PATCH') return Response.json({ detail: 'Method Not Allowed' }, { status: 405 })
    if (options.method === 'GET') return Response.json({
      model: 'provider/current', parameters: { reasoning_effort: 'low', temperature: 0.3 },
      capabilities: { reasoning_effort: ['low', 'high'], temperature: true }, prompt: 'Updated prompt', pending_root: true, root: false,
    })
    return Response.json(JSON.parse(options.body))
  })
  const saved = await saveModelSettings(settingsPath, { reasoning_effort: 'high' })
  assert.deepEqual(saved, {
    prompt: 'Updated prompt', root: true, model: 'provider/current', parameters: { temperature: 0.3, reasoning_effort: 'high' },
  })
  assert.deepEqual(calls.map(([, method]) => method), ['PATCH', 'GET', 'PUT'])

  const reset = await saveModelSettings(settingsPath, { reasoning_effort: null })
  assert.deepEqual(reset.parameters, { temperature: 0.3 })
})

test('older settings routes use the selected model capabilities when changing models', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'PATCH') return Response.json({ detail: 'Method Not Allowed' }, { status: 405 })
    if (options.method === 'PUT') return Response.json(JSON.parse(options.body))
    if (url === settingsPath) return Response.json({
      model: 'provider/current', parameters: { reasoning_effort: 'high', temperature: 0.3, max_output: 2048 },
      prompt: 'Keep this', pending_root: false,
    })
    assert.equal(url, settingsPath.replace('/settings', '/model-capabilities') + '?model=provider%2Fother')
    return Response.json({ reasoning_effort: ['low'], max_output: true })
  })
  assert.deepEqual(await saveModelSettings(settingsPath, { model: 'provider/other' }), {
    model: 'provider/other', prompt: 'Keep this', root: false, parameters: { max_output: 2048 },
  })
})

test('a settings conflict does not retry through PUT', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: 'Wait for the Creature to finish before applying changes' }, { status: 409 }),
  )
  await assert.rejects(saveModelSettings(settingsPath, { reasoning_effort: 'high' }), /Wait for the Creature/)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(fetch.mock.calls[0].arguments[1].method, 'PATCH')
})
