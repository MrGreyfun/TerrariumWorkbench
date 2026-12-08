import assert from 'node:assert/strict'
import test from 'node:test'
import { toolMedia } from '../web/src/stores/toolMedia.js'
import { clipboardImages, messageImages } from '../web/src/stores/chatImages.js'

test('clipboard image detection only uses files, even when generic text names an image', () => {
  const file = { type: 'image/png', name: 'shot.png' }
  for (const text of ['C:\\Pictures\\shot.png', 'shot.png', 'https://example.test/shot.png']) {
    assert.deepEqual(clipboardImages({ items: [{ kind: 'string', type: 'text/plain' }], files: [], getData: () => text }), [])
  }
  assert.deepEqual(clipboardImages({ items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] }), [file])
})

test('previews recorded image parts and skips truncated or non-artifact URLs', () => {
  const media = url => ({ type: 'image_url', image_url: { url } })
  const artifact = '/api/sessions/test/artifacts/images/shot.png'
  assert.deepEqual(messageImages([
    media('data:image/png;base64,YW…'), media('file:///not-a-web-artifact.png'), media(artifact),
  ]), [{ url: artifact, name: 'Image 3' }])
})
test('accepts KT local media references without treating remote or non-media files as previews', () => {
  const image = url => ({ type: 'image_url', image_url: { url } })
  const clip = { type: 'file', file: { mime: 'video/mp4', path: 'C:\\project\\clip.mp4', name: 'clip.mp4' } }
  const media = toolMedia([
    image('file:///C:/project/a%20picture.png'), clip,
    image('file://remote/share/image.png'), image('https://example.invalid/pixel.png'),
    image('file:///C:/project/plain.txt'), image('data:image/svg+xml;base64,PHN2Zz4='),
  ], { artifacts: [{ url: '/api/sessions/s/artifacts/notes.txt', relative_path: 'notes.txt' }] })
  assert.deepEqual(media.filter(item => item.url).map(item => [item.kind, item.url, item.download]), [
    ['image', '/api/files/raw?path=C%3A%2Fproject%2Fa%20picture.png', false],
    ['video', '/api/files/raw?path=C%3A%5Cproject%5Cclip.mp4', false],
    ['file', '/api/sessions/s/artifacts/notes.txt', true],
  ])
  assert.equal(media.filter(item => item.kind === 'image' && !item.url && !item.download).length, 4)
})
