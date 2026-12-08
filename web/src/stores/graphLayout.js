// Port heights are shared with CanvasNode so layout always uses the visible sockets.
export const portHeight = { listen: 23, input: 39, send: 23, output: 39, publish: 30, deliver: 30 }
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
const round = value => Math.round(value * 10) / 10

export async function layoutGraph(engine, nodes, links) {
  const children = [...nodes].sort(byId).map(({ id, width, height }) => ({
    id, width, height,
    layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    ports: [],
  }))
  const byNode = new Map(children.map(node => [node.id, node]))
  const edges = []
  for (const link of [...links].sort(byId)) {
    const source = byNode.get(link.source)
    const target = byNode.get(link.target)
    if (!source || !target) continue
    // Give each cable its own lane, even when several end at the same visible socket.
    const from = JSON.stringify(['source', link.id])
    const to = JSON.stringify(['target', link.id])
    source.ports.push({
      id: from, x: source.width, y: portHeight[link.sourceHandle], width: 0, height: 0,
      layoutOptions: { 'elk.port.side': 'EAST' },
    })
    target.ports.push({
      id: to, x: 0, y: portHeight[link.targetHandle], width: 0, height: 0,
      layoutOptions: { 'elk.port.side': 'WEST' },
    })
    edges.push({ id: link.id, sources: [from], targets: [to] })
  }
  const graph = await engine.layout({
    id: 'canvas', children, edges,
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'SPLINES',
      'elk.layered.edgeRouting.splines.mode': 'CONSERVATIVE',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.spacing.nodeNode': '72',
      'elk.spacing.edgeNode': '32',
      'elk.spacing.edgeEdge': '18',
      'elk.spacing.componentComponent': '90',
      'elk.layered.spacing.nodeNodeBetweenLayers': '140',
      'elk.layered.spacing.edgeNodeBetweenLayers': '38',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '18',
    },
  })
  const positions = Object.fromEntries(graph.children.map(({ id, x, y }) => [id, { x, y }]))
  const routes = {}
  for (const edge of graph.edges) {
    const section = edge.sections?.[0]
    if (!section?.bendPoints?.length) continue
    // ELK returns cubic control points in triples after the start point.
    const points = [section.startPoint, ...section.bendPoints, section.endPoint]
    if ((points.length - 1) % 3 === 0) {
      routes[edge.id] = points.map(({ x, y }) => [round(x), round(y)])
    }
  }
  return { positions, routes }
}

export function splinePath(points, { sourceX, sourceY, targetX, targetY }) {
  if (!points?.length) return null
  const last = points.length - 1
  const dx = sourceX - points[0][0], dy = sourceY - points[0][1]
  const tx = targetX - points[last][0], ty = targetY - points[last][1]
  // Vue Flow anchors arrows on the rim of the handle. If a card has actually
  // moved, let its cable follow the live handle with Vue Flow's own Bezier.
  if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(tx), Math.abs(ty)) > 12) return null
  const controls = points.slice(1, -1).map(([x, y]) => {
    // Repeated endpoint controls must receive the same offset or arrows turn backwards.
    const from = Math.hypot(x - points[0][0], y - points[0][1])
    const to = Math.hypot(x - points[last][0], y - points[last][1])
    const t = from / (from + to)
    return [round(x + dx * (1 - t) + tx * t), round(y + dy * (1 - t) + ty * t)]
  })
  // ELK parks the last two controls of some splines on the endpoint. That
  // segment is a straight line drawn with a zero end tangent, and the arrow
  // marker then takes its direction from floating-point noise. Spread the
  // controls along the same line, or hand a too-short run to Vue Flow's Bezier.
  const gap = ([x, y]) => Math.hypot(x - targetX, y - targetY)
  const tip = controls.length - 1
  if (tip >= 1 && gap(controls[tip]) < .5) {
    const from = tip >= 2 ? controls[tip - 2] : [sourceX, sourceY]
    if (gap(controls[tip - 1]) >= .5) {
      controls[tip] = controls[tip - 1]
    } else if (gap(from) >= 2) {
      const along = share => [from[0] + (targetX - from[0]) * share, from[1] + (targetY - from[1]) * share]
      controls[tip - 1] = along(1 / 3)
      controls[tip] = along(2 / 3)
    } else {
      return null
    }
  }
  return `M ${sourceX},${sourceY} C ${controls.map(point => point.join(',')).join(' ')} ${targetX},${targetY}`
}
