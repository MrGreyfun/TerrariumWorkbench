import { channelKey, creatureKey } from './chat.js'

export function portPairs(graph) {
  const edges = []
  const channels = new Set(graph.channels.map(channel => channel.name))
  for (const creature of graph.creatures) {
    const id = creatureKey(creature.creature_id)
    for (const name of creature.send_channels || []) {
      if (!channels.has(name)) continue
      edges.push({
        id: JSON.stringify([id, 'send', name]), source: id, target: channelKey(name),
        sourceHandle: 'send', targetHandle: 'publish', data: { channel: name, creature: creature.creature_id, direction: 'send' },
      })
    }
    for (const name of creature.listen_channels || []) {
      if (!channels.has(name)) continue
      edges.push({
        id: JSON.stringify([id, 'listen', name]), source: channelKey(name), target: id,
        sourceHandle: 'deliver', targetHandle: 'listen', data: { channel: name, creature: creature.creature_id, direction: 'listen' },
      })
    }
  }
  for (const output of graph.output_edges || []) {
    if (!output.to_creature_id) continue
    edges.push({
      id: JSON.stringify(['output', output.from, output.edge_id]), source: creatureKey(output.from), target: creatureKey(output.to_creature_id),
      sourceHandle: 'output', targetHandle: 'input', data: { output },
    })
  }
  return edges
}

export function connectionType({ source, target, sourceHandle, targetHandle }) {
  if (source === target) return null
  return {
    'send:publish': 'send',
    'deliver:listen': 'listen',
    'output:input': 'output',
  }[`${sourceHandle}:${targetHandle}`] || null
}

export function followGraph(graphs, current, creature) {
  return (creature && graphs.find(graph => graph.creatures.some(item => item.creature_id === creature))?.graph_id) ||
    (graphs.some(graph => graph.graph_id === current) ? current : null)
}

export function canvasShortcut(event, kind, canPaste) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return null
  const key = event.key.toLowerCase()
  if (event.ctrlKey || event.metaKey) {
    if (key === 'c' && kind === 'creature') return 'copy'
    if (key === 'v' && canPaste) return 'paste'
  } else if (key === 'delete' && (kind === 'creature' || kind === 'channel')) {
    return 'delete'
  }
  return null
}

const channelPalette = [
  '#357966', '#3d70aa', '#97603e', '#8862a2', '#9f4f6a', '#738039',
  '#387e91', '#a46b20', '#6759a8', '#976067', '#356a59', '#566d8b',
]

export function assignChannelColors(names, previous = {}) {
  const ordered = [...names].sort()
  const colors = new Map(ordered.filter(name => channelPalette.includes(previous[name]))
    .map(name => [name, previous[name]]))
  const used = new Set(colors.values())
  for (const [index, name] of ordered.entries()) {
    if (colors.has(name)) continue
    const color = channelPalette.find(entry => !used.has(entry)) || channelPalette[index % channelPalette.length]
    colors.set(name, color)
    used.add(color)
  }
  return Object.fromEntries(colors)
}

export function defaultNodeSize(kind) {
  return kind === 'channel' ? { width: 312, height: 266 } : { width: 400, height: 720 }
}

export function gridPositions(nodes) {
  const positions = []
  let y = 48
  for (let index = 0; index < nodes.length; index += 3) {
    const row = nodes.slice(index, index + 3)
    let x = 40
    for (const node of row) {
      positions.push([node.id, { x, y }])
      x += node.width + 56
    }
    y += Math.max(...row.map(node => node.height)) + 56
  }
  return Object.fromEntries(positions)
}

export function resizeNode(start, handle, dx, dy, kind) {
  const left = handle.includes('w')
  const top = handle.includes('n')
  const width = left || handle.includes('e')
    ? Math.max(kind === 'channel' ? 224 : 280, start.width + (left ? -dx : dx))
    : start.width
  const height = top || handle.includes('s')
    ? Math.max(kind === 'channel' ? 180 : 250, start.height + (top ? -dy : dy))
    : start.height
  return {
    width, height,
    x: start.x + (left ? start.width - width : 0),
    y: start.y + (top ? start.height - height : 0),
  }
}
