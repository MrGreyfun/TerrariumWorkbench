export async function request(url, options) {
  const response = await requestResponse(url, options)
  return response.headers.get('content-type')?.includes('application/json') ? response.json() : null
}

export async function requestResponse(url, { method = 'GET', body, signal, headers } = {}) {
  const response = await fetch(url, {
    method,
    signal,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const data = response.headers.get('content-type')?.includes('application/json')
      ? await response.json().catch(() => null)
      : null
    const detail = data?.detail
    const error = new Error(
      (typeof detail === 'string' ? detail : detail?.message) ||
      (Array.isArray(detail) ? detail.map(item => item.msg).join('; ') : '') ||
      `KT request failed (${response.status})`,
    )
    error.status = response.status
    error.auth = response.headers.get('X-Auth-Required') || (detail?.error === 'admin_required' ? 'admin' : '')
    throw error
  }
  return response
}

// A KT app artifact lives in its session's artifact namespace, which can
// differ from the runtime graph id. Never treat an arbitrary URL as an app.
export async function requestAppDocument(url, sha256, signal) {
  const match = typeof url === 'string' && /^\/api\/sessions\/([^/?#\\]+)\/artifacts\/apps\/docs\/([a-f0-9]{64})\.html$/.exec(url)
  const namespace = match && decodeURIComponent(match[1])
  if (!namespace || /[/\\\x00-\x1f]|^\.{1,2}$/.test(namespace) || (sha256 && match[2] !== sha256)) {
    throw new Error('Invalid KT app document address.')
  }
  const response = await requestResponse(url, { signal })
  const html = await response.text()
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html))
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    if (hex !== match[2]) throw new Error('The app document does not match its saved version.')
  }
  return html
}

export function requestChatHistory(graphId, target, cursor) {
  const query = new URLSearchParams({ limit: '200' })
  if (cursor?.before) {
    query.set('before', cursor.before)
    query.set('history_id', cursor.history_id)
    query.set('stream', cursor.stream)
  }
  return request(`/api/sessions/${encodeURIComponent(graphId)}/creatures/${encodeURIComponent(target)}/history?${query}`)
}

export function copyCreature(graphId, creatureId) {
  const base = `/api/workbench/sessions/${encodeURIComponent(graphId)}/creatures/${encodeURIComponent(creatureId)}`
  return request(`${base}/copy`, { method: 'POST' })
}

export function pasteCreature(token, graphId, projectId) {
  return request('/api/workbench/paste-creature', {
    method: 'POST', body: { token, graph_id: graphId, project_id: projectId },
  })
}

export function deleteCanvasNode(graphId, node) {
  const graph = encodeURIComponent(graphId)
  const path = node.kind === 'channel'
    ? `topology/${graph}/channels/${encodeURIComponent(node.name)}`
    : `active/${graph}/creatures/${encodeURIComponent(node.info.creature_id)}`
  return request(`/api/sessions/${path}`, { method: 'DELETE' })
}

export function requestMessageQueue(graphId, creatureId, { id, steer, ...options } = {}) {
  const base = `/api/workbench/sessions/${encodeURIComponent(graphId)}/creatures/${encodeURIComponent(creatureId)}/message-queue`
  const entry = id === undefined ? '' : `/${encodeURIComponent(id)}`
  return request(`${base}${entry}${steer ? '/steer' : ''}`, options)
}

export async function selectPath(kind, path, directory, signal) {
  try {
    const result = await request('/api/workbench/select-path', { method: 'POST', body: { kind, path, directory }, signal })
    return result.path
  } catch (error) {
    if (error.status === 404) {
      throw new Error('Restart the Workbench backend to use the system path chooser. You can also enter the path manually.')
    }
    throw error
  }
}

export function modelCapabilities(settingsPath, model, signal) {
  return request(`${settingsPath.replace(/\/settings$/, '/model-capabilities')}?model=${encodeURIComponent(model)}`, { signal })
}

export async function saveModelSettings(settingsPath, change) {
  try {
    return await request(settingsPath, { method: 'PATCH', body: change })
  } catch (error) {
    if (error.status !== 405) throw error
  }

  // Older Workbench servers use PUT for the complete settings form.
  const current = await request(settingsPath)
  const model = change.model ?? current.model
  const capabilities = model === current.model ? current.capabilities : await modelCapabilities(settingsPath, model)
  const { reasoning_effort: previousEffort, ...sampling } = current.parameters
  const parameters = Object.fromEntries(Object.entries(sampling).filter(([key]) => capabilities[key]))
  const effort = Object.hasOwn(change, 'reasoning_effort') ? change.reasoning_effort : previousEffort
  if (effort != null && (Object.hasOwn(change, 'reasoning_effort') || capabilities.reasoning_effort?.includes(effort))) {
    parameters.reasoning_effort = effort
  }
  return request(settingsPath, { method: 'PUT', body: { model, parameters, prompt: current.prompt, root: current.pending_root } })
}

export function socketUrl(path) {
  const { host, protocol } = window.location
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}${path}`
}
