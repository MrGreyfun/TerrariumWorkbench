import MarkdownIt from 'markdown-it'
import { canHighlight, highlight } from './highlight.js'

// Fenced blocks in a registered language come back highlighted; anything else keeps markdown-it's plain rendering.
const markdown = new MarkdownIt({
  html: false, breaks: true, linkify: true,
  highlight: (code, language) => canHighlight(language) ? `<pre class="hljs"><code>${highlight(code, language)}</code></pre>` : '',
})
const renderImage = markdown.renderer.rules.image

markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const image = renderImage(tokens, index, options, env, renderer)
  if (!env.previewImages) return image
  const link = tokens.slice(0, index).findLast(token => token.type === 'link_open' || token.type === 'link_close')
  if (link?.type === 'link_open') return image
  const label = markdown.utils.escapeHtml(tokens[index].attrGet('alt') || 'image')
  return `<button type="button" class="markdown-image-preview" aria-label="Preview ${label}">${image}</button>`
}

export const renderMarkdown = (content, previewImages = false) => markdown.render(content || '', { previewImages })

export function markdownHeadings(source) {
  const tokens = markdown.parse(source, {})
  return tokens.flatMap((token, index) => token.type === 'heading_open' && token.level === 0
    ? [{ line: token.map[0], bodyStart: token.map[1], level: Number(token.tag[1]), label: tokens[index + 1].content }]
    : [])
}
