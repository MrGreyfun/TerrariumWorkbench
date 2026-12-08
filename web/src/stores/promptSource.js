import { markdownHeadings } from '../markdown.js'

export function promptSource(text, ranges = []) {
  const pieces = text.split(/(\r\n|\n|\r)/)
  const lines = []
  for (let index = 0; index < pieces.length; index += 2) {
    lines.push({ line: index / 2, text: pieces[index], eol: pieces[index + 1] || '' })
  }
  const headings = new Map(markdownHeadings(text).map(heading => [heading.line, heading]))

  function addFold(heading, end) {
    while (end > heading.bodyStart && !lines[end - 1].text.trim()) end--
    if (end > heading.bodyStart) lines[heading.line].fold = { ...heading, endLine: end }
  }

  function foldHeadings(start, end) {
    const stack = []
    for (let line = start; line < end; line++) {
      const heading = headings.get(line)
      if (!heading || heading.bodyStart > end) continue
      while (stack.length && stack.at(-1).level >= heading.level) addFold(stack.pop(), line)
      stack.push(heading)
    }
    for (const heading of stack) addFold(heading, end)
  }

  function foldRanges(start, end, regions, insideToolDocs = false) {
    let cursor = start
    for (const { startLine, endLine, children } of regions) {
      if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < cursor || endLine <= startLine || endLine > end) continue
      foldHeadings(cursor, startLine)
      const root = (insideToolDocs || children?.length) ? headings.get(startLine) : null
      let body = startLine
      if (root && root.bodyStart <= endLine) {
        addFold(root, endLine)
        body = root.bodyStart
      }
      // Each tool document has its own heading hierarchy inside the documentation section.
      foldRanges(body, endLine, children || [], Boolean(children?.length))
      cursor = endLine
    }
    foldHeadings(cursor, end)
  }

  // The runtime indexes LF and CRLF. Markdown also accepts a standalone CR.
  foldRanges(0, lines.length, /\r(?!\n)/.test(text) ? [] : ranges)
  return lines
}

export function visiblePromptLines(lines, collapsed) {
  const visible = []
  for (let index = 0; index < lines.length; index++) {
    const { fold } = lines[index]
    if (fold && collapsed.has(index)) {
      visible.push(...lines.slice(index, fold.bodyStart))
      index = fold.endLine - 1
    } else {
      visible.push(lines[index])
    }
  }
  return visible
}
