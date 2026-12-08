import { artifactUrl, messageImages } from './chatImages.js'

const images = /\.(?:png|jpe?g|webp|gif)$/i
const videos = /\.(?:mp4|webm|og[gv]|mov|m4v|mkv)$/i
const rawPath = '/api/files/raw?path='
const fileName = value => typeof value === 'string' ? value.split(/[\\/]/).at(-1) : undefined
const recordedString = value => typeof value === 'string' && value !== '…' ? value : ''

function localMediaUrl(value, kind) {
  if (typeof value !== 'string' || !['image', 'video'].includes(kind)) return ''
  let path = value
  try {
    if (value.startsWith('file://')) {
      const url = new URL(value)
      if ((url.hostname && url.hostname !== 'localhost') || url.search || url.hash) return ''
      path = decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:\/)/, '')
    } else if (value.startsWith(rawPath)) {
      const query = new URLSearchParams(value.slice(rawPath.indexOf('?') + 1))
      if (query.size !== 1) return ''
      path = query.get('path')
    }
  } catch {
    return ''
  }
  if (!path || !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path) || /[\u0000-\u001f]/.test(path)) return ''
  if (!(kind === 'image' ? images : videos).test(path)) return ''
  return rawPath + encodeURIComponent(path)
}

export function mergeToolMedia(previous = [], incoming = []) {
  if (!incoming.length) return previous
  const key = item => item.url || JSON.stringify([item.path, item.name, item.content])
  const items = new Map(previous.map(item => [key(item), item]))
  for (const item of incoming) {
    const id = key(item)
    const known = items.get(id)
    if (!known) items.set(id, item)
    else items.set(id, {
      ...item, ...known, name: known.name || item.name,
      kind: known.kind === 'file' ? item.kind : known.kind, download: known.download || item.download,
    })
  }
  return [...items.values()]
}

export function toolMedia(parts, metadata, preview) {
  const items = []
  function add(kind, value, name, file) {
    const artifact = artifactUrl(value)
    const inline = kind === 'image' && messageImages([{ type: 'image', url: value }])[0]?.url
    const url = artifact || inline || localMediaUrl(value, kind)
    if (url || file) items.push({ kind, url, name, download: Boolean(artifact), ...file })
    else if (kind === 'image' && recordedString(value) && !value.endsWith('…')) {
      const path = value.startsWith('data:') ? undefined : value
      items.push({ kind, url: '', name: name || fileName(path) || 'Image', path, download: false })
    }
  }
  for (const part of parts || []) {
    if (part?.type === 'image_url' || part?.type === 'image') {
      const value = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url ?? part.url
      add('image', value, part.meta?.source_name)
    } else if (part?.type === 'file') {
      const { mime, path, name, content, encoding, data_base64: data } = part.file || {}
      if (![path, name, content, data].some(recordedString)) continue
      const kind = /^video\//.test(mime) ? 'video' : /^image\//.test(mime) ? 'image' : 'file'
      const file = encoding !== 'base64' && recordedString(content) ? { content } : {}
      if (recordedString(path) && !artifactUrl(path) && !localMediaUrl(path, kind)) file.path = path
      add(kind, path, recordedString(name) || fileName(recordedString(path)) || 'File', file)
    }
  }
  if (preview?.kind === 'image') add('image', preview.content, fileName(preview.file_path))
  for (const artifact of Array.isArray(metadata?.artifacts) ? metadata.artifacts : []) {
    const url = artifactUrl(artifact?.url)
    if (!url) continue
    const kind = artifact.kind === 'image' || images.test(url) ? 'image'
      : artifact.kind === 'video' || videos.test(url) ? 'video' : 'file'
    add(kind, url, fileName(artifact.relative_path))
  }
  return mergeToolMedia([], items)
}

function resultText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part?.text || part?.content).filter(value => typeof value === 'string' && value).join('\n')
  return content == null ? '' : JSON.stringify(content)
}

export function toolResult(frame) {
  const output = frame.output ?? frame.result ?? frame.detail
  const parts = Array.isArray(frame.result) ? frame.result : Array.isArray(output) ? output : []
  const metadata = frame.tool_metadata ?? frame.metadata?.tool_metadata ?? frame.metadata?.session_metadata ?? frame.metadata
  const canvasPreview = frame.canvas_preview || frame.metadata?.canvas_preview
  return {
    output: resultText(output) || resultText(parts), error: resultText(frame.error),
    media: toolMedia(parts, metadata, canvasPreview), canvasPreview,
  }
}

export function toolOutputText({ output = '', error }) {
  return error && !output.includes(error) ? [output, error].filter(Boolean).join('\n') : output
}

export function toolMediaSummary(media = []) {
  return ['image', 'video', 'file'].map(kind => {
    const count = media.filter(item => item.kind === kind).length
    return count ? `${count} ${kind}${count === 1 ? '' : 's'}` : ''
  }).filter(Boolean).join(' · ')
}

export function snapshotToolResult(item) {
  return { ...item, type: 'tool_result', call_id: item.tool_call_id, output: item.content }
}

// A sub-agent tags each result with the tool name so its model can tell results apart; the views show the result itself.
export function untagToolResult(item) {
  if (item.role !== 'tool' || typeof item.content !== 'string') return item
  const tag = `[${item.name}]`
  if (!item.content.startsWith(tag)) return item
  const rest = item.content.slice(tag.length)
  if (rest.startsWith('\n')) return { ...item, content: rest.slice(1) }
  return rest.startsWith(' Error: ') ? { ...item, content: '', error: rest.slice(8) } : item
}
