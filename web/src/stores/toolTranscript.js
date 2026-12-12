export function transcriptEntries(messages) {
  const entries = []
  for (const row of messages) {
    if (row.role !== 'tool') {
      entries.push({ id: row.id, row })
      continue
    }
    const previous = entries.at(-1)
    if (previous?.calls && previous.calls[0].turn === row.turn) {
      previous.calls.push(row)
    } else {
      entries.push({ id: row.id, calls: [row] })
    }
  }
  return entries
}

export function toolGroupExpanded(calls, defaultExpanded = false) {
  if (calls.some(call => call.groupExpanded === true)) return true
  return calls.every(call => call.groupExpanded === undefined) && (defaultExpanded || calls.some(call => call.expanded))
}

export function setToolGroupExpanded(calls, expanded) {
  for (const call of calls) call.groupExpanded = expanded
}

export const toolStatus = {
  running: 'Running', done: 'Completed', failed: 'Failed', interrupted: 'Interrupted',
}

export function toolGroupStatus(calls) {
  return ['running', 'failed', 'interrupted'].flatMap(state => {
    const count = calls.filter(call => call.state === state).length
    return count ? [{ state, label: `${count} ${toolStatus[state].toLowerCase()}` }] : []
  })
}

function parseArguments(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

const actions = {
  bash: 'Run command', python: 'Run Python', read: 'Read file', write: 'Write file', edit: 'Edit file', multi_edit: 'Edit file',
  glob: 'Find files', grep: 'Search contents', tree: 'List directory',
}

export const toolAction = name => Object.hasOwn(actions, name) ? actions[name] : name

function readRange(path, args) {
  const offset = Number(args?.offset || 0)
  const limit = Number(args?.limit || 0)
  if (!offset && !limit) return ''
  const unit = /\.pdf$/i.test(path) ? 'page' : 'line'
  return limit ? `${unit}s ${offset + 1}–${offset + limit}` : `from ${unit} ${offset + 1}`
}

const fileName = path => path.split(/[/\\]/).at(-1)

function numberedRead(output, truncated) {
  const lines = []
  let notice = ''
  const records = output.match(/[^\r\n]*(?:\r\n|\n|$)/g) || []
  for (const [index, record] of records.entries()) {
    if (!record && index === records.length - 1) break
    const match = /^ *(\d+)→([^\r\n]*)(\r?\n)?$/.exec(record)
    if (!match) {
      const suffix = records.slice(index).join('').trim()
      if (!lines.length || !/^(?:\.\.\. \(showing lines |\[Output truncated at )/.test(suffix)) return null
      notice = suffix
      lines.at(-1).ending = ''
      break
    }
    const truncation = / \.\.\. \(line truncated, \d+ chars\)$/.exec(match[2])?.index === 2000
    if (truncation) truncated = true
    lines.push({ number: Number(match[1]), text: truncation ? match[2].replace(/ \.\.\. \(line truncated, \d+ chars\)$/, '') : match[2], ending: match[3] || '' })
  }
  return lines.length ? { lines, copy: lines.map(line => line.text + line.ending).join(''), notice, partial: truncated || Boolean(notice) } : null
}

function resultDiff(output, truncated) {
  const header = /^--- .+\r?\n\+\+\+ .+\r?\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.exec(output)
  if (!header) return { output }
  const copy = output.slice(header.index)
  let before = 0
  let after = 0
  let added = 0
  let removed = 0
  let verified = true
  let oldRemaining = 0
  let newRemaining = 0
  const lines = []
  const records = copy.split(/\r?\n/).slice(2)
  if (records.at(-1) === '') records.pop()
  for (const line of records) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      verified &&= !oldRemaining && !newRemaining
      before = Number(hunk[1])
      after = Number(hunk[3])
      oldRemaining = Number(hunk[2] ?? 1)
      newRemaining = Number(hunk[4] ?? 1)
      continue
    }
    const marker = line[0]
    if (marker === '+') {
      added += 1
      newRemaining -= 1
      lines.push({ text: line, kind: 'added', number: after++ })
    } else if (marker === '-') {
      removed += 1
      oldRemaining -= 1
      lines.push({ text: line, kind: 'removed', number: before++ })
    } else if (marker === ' ') {
      before += 1
      oldRemaining -= 1
      newRemaining -= 1
      lines.push({ text: line, number: after++ })
    } else {
      lines.push({ text: line })
    }
  }
  const partial = truncated || !verified || Boolean(oldRemaining || newRemaining)
  return { output: output.slice(0, header.index).trimEnd(), preview: { lines, copy, partial, diff: true }, added, removed }
}

function requestedEdit(name, args) {
  if (name === 'multi_edit') return args?.edits && JSON.stringify(args.edits, null, 2)
  if (typeof args?.diff === 'string') return args.diff
  if (typeof args?.old === 'string' || typeof args?.new === 'string') {
    return `Old text\n${args.old ?? ''}\n\nNew text\n${args.new ?? ''}`
  }
}

export function presentTool(message, includeDetails = true) {
  const name = message.by
  const args = parseArguments(message.args)
  const path = typeof args?.path === 'string' ? args.path : message.canvasPreview?.file_path || ''
  const label = fileName(path) || path
  const rawArgs = includeDetails && (typeof args === 'string' ? args : JSON.stringify(args, null, 2))
  const output = includeDetails ? message.content || '' : ''
  const model = { action: toolAction(name), summary: '', rawArgs, output, outputLabel: 'Result' }

  switch (name) {
    case 'bash': {
      const command = args?.command ?? args?.cmd ?? args?.script
      return {
        ...model, command: typeof command === 'string' ? command : '',
        summary: args?.description || (typeof command === 'string' ? command.trim().split(/\r?\n/, 1)[0] : ''),
        shell: args?.type, directory: args?.cwd || args?.working_dir, outputLabel: 'Output',
      }
    }
    case 'python': {
      const code = typeof args?.code === 'string' ? args.code : ''
      return { ...model, code, summary: code.trim().split(/\r?\n/, 1)[0], outputLabel: 'Output' }
    }
    case 'read': {
      const preview = numberedRead(output, Boolean(message.details?.result))
      return { ...model, summary: [label, readRange(path, args)].filter(Boolean).join(' · '), path, outputLabel: 'File content', preview }
    }
    case 'write': {
      const outcome = message.state === 'done' && /^(Created|Updated) [^\r\n]+? \((\d+) lines?, \d+ bytes?\)/.exec(message.content || '')
      const summary = [label, outcome && (outcome[1] === 'Created' ? 'Created' : 'Overwritten')].filter(Boolean).join(' · ')
      const totals = outcome ? { added: Number(outcome[2]), removed: 0 } : null
      const recorded = typeof args?.content === 'string' && !message.details?.args ? args.content : message.canvasPreview?.content
      const preview = includeDetails && message.state === 'done' && typeof recorded === 'string' ? {
        copy: recorded, lines: recorded ? recorded.split(/\r?\n/).map((line, index) => ({ text: line, number: index + 1, kind: 'added' })) : [],
        partial: Boolean(message.details?.args && message.canvasPreview?.truncated),
      } : null
      // Without a written result, show what the call asked for, as an edit without a diff does.
      const requested = includeDetails && !preview && typeof recorded === 'string' ? recorded : ''
      return { ...model, summary, path, outputLabel: 'Write result', preview, totals, requested }
    }
    case 'edit':
    case 'multi_edit': {
      const result = resultDiff(message.content || '', Boolean(message.details?.result))
      const totals = result.preview && !result.preview.partial ? { added: result.added, removed: result.removed } : null
      return {
        ...model, ...(includeDetails ? result : {}), summary: label, path, outputLabel: 'Edit result', totals,
        requested: includeDetails && !result.preview ? requestedEdit(name, args) : '',
      }
    }
    case 'grep':
    case 'glob':
      return { ...model, summary: [args?.pattern, path].filter(Boolean).join(' in '), outputLabel: 'Matches' }
    case 'tree':
      return { ...model, summary: path || args?._body || '', outputLabel: 'Directory contents' }
    default:
      return model
  }
}
