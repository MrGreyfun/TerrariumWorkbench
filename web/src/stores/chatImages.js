export const imageTypes = ['image/png', 'image/jpeg', 'image/webp']
const maxCount = 4
const maxSingle = 5 * 1024 * 1024
const maxTotal = 10 * 1024 * 1024
const imageData = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/
const artifactPath = /^\/api\/sessions\/[^/]+\/artifacts\/[^?#\\]+$/

export function artifactUrl(value) {
  if (typeof value !== 'string' || !artifactPath.test(value)) return ''
  const { pathname } = new URL(value, 'http://workbench.local')
  return artifactPath.test(pathname) ? pathname : ''
}

export function clipboardImages(clipboard) {
  const files = Array.from(clipboard?.items || []).filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(Boolean)
  return files.length ? files : Array.from(clipboard?.files || []).filter(file => file.type.startsWith('image/'))
}

export async function readDraftImage(file, existing) {
  if (!imageTypes.includes(file.type)) throw new Error('Choose a PNG, JPEG, or WebP image.')
  if (!file.size || file.size > maxSingle) throw new Error('Each image must be between 1 byte and 5 MiB.')
  if (existing.length >= maxCount) throw new Error('A message can contain up to 4 images.')
  if (existing.reduce((total, image) => total + image.size, file.size) > maxTotal) {
    throw new Error('Images in one message must total 10 MiB or less.')
  }
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const signature = Array.from(header).map(byte => byte.toString(16).padStart(2, '0')).join('')
  const valid = file.type === 'image/png' ? signature.startsWith('89504e470d0a1a0a')
    : file.type === 'image/jpeg' ? signature.startsWith('ffd8ff') : /^52494646.{8}57454250/.test(signature)
  if (!valid) throw new Error('The selected file does not match its image format.')
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Could not read the image.'))
    reader.readAsDataURL(file)
  })
  return { id: crypto.randomUUID(), name: file.name || 'Pasted image', size: file.size, url }
}

export function imageMessageParts(text, images) {
  return [
    ...(text.trim() ? [{ type: 'text', text: text.trim() }] : []),
    ...images.map(image => ({ type: 'image_url', image_url: { url: image.url }, meta: { source_name: image.name } })),
  ]
}

export function messageImages(content) {
  if (!Array.isArray(content)) return []
  return content.flatMap((part, index) => {
    if (part?.type !== 'image_url' && part?.type !== 'image') return []
    const value = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url ?? part.url
    const url = typeof value === 'string' && imageData.test(value) ? value : artifactUrl(value)
    return url ? [{ url, name: part.meta?.source_name || `Image ${index + 1}` }] : []
  })
}

export function imageDraftFromMessage(message) {
  const attachments = message.images.filter(image => imageData.test(image.url)).map(image => {
    const payload = image.url.slice(image.url.indexOf(',') + 1)
    const size = Math.floor(payload.replace(/=+$/, '').length * 3 / 4)
    return { ...image, id: crypto.randomUUID(), size }
  })
  return attachments.length ? { draft: message.content, attachments } : null
}
