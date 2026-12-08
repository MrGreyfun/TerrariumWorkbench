import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { portPairs } from '../web/src/stores/canvas.js'
import { layoutGraph, portHeight, splinePath } from '../web/src/stores/graphLayout.js'

const require = createRequire(new URL('../web/package.json', import.meta.url))
const Elk = require('elkjs/lib/elk.bundled.js')
const engine = new Elk()

test('puts a publisher, channel and subscriber in flow order, and packs an isolated node', async () => {
  const nodes = ['creature:b', 'channel:review', 'creature:z', 'creature:a'].map(id => ({ id, width: 400, height: 720 }))
  const links = portPairs({
    channels: [{ name: 'review' }],
    creatures: [{ creature_id: 'a', send_channels: ['review'] }, { creature_id: 'b', listen_channels: ['review'] }],
  })
  const layout = await layoutGraph(engine, nodes, links)
  assert.ok(Number.isFinite(layout.positions['creature:z'].y))
  for (const { source, target } of links) {
    assert.ok(layout.positions[source].x + 400 < layout.positions[target].x)
  }
  assert.deepEqual(await layoutGraph(engine, nodes.toReversed(), links.toReversed()), layout)
})

test('routes the SWE team feedback loops and parallel handoffs around resized chat panels', async () => {
  const names = ['feedback', 'report_to_root', 'results', 'reviewer', 'swe', 'tasks', 'team_chat']
  const creatures = [
    { creature_id: 'reviewer', listen_channels: ['team_chat', 'reviewer'], send_channels: ['feedback', 'results', 'team_chat', 'report_to_root'] },
    { creature_id: 'root', listen_channels: names },
    { creature_id: 'swe', listen_channels: ['tasks', 'feedback', 'team_chat', 'swe'], send_channels: ['team_chat', 'report_to_root'] },
  ]
  const links = portPairs({
    channels: names.map(name => ({ name })), creatures,
    output_edges: [
      { from: 'swe', edge_id: 'to-root', to_creature_id: 'root' },
      { from: 'reviewer', edge_id: 'to-root', to_creature_id: 'root' },
      { from: 'swe', edge_id: 'to-reviewer', to_creature_id: 'reviewer' },
    ],
  })
  const nodes = [
    ...creatures.map(({ creature_id }) => ({ id: 'creature:' + creature_id, width: creature_id === 'reviewer' ? 540 : 400, height: 720 })),
    ...names.map(name => ({ id: 'channel:' + name, width: 312, height: name === 'tasks' ? 300 : 92 })),
  ]
  const { positions, routes } = await layoutGraph(engine, nodes, links)
  const boxes = nodes.map(node => ({ ...node, ...positions[node.id] }))
  assert.equal(Object.keys(routes).length, 22)
  for (const [index, a] of boxes.entries()) {
    for (const b of boxes.slice(index + 1)) {
      assert.ok(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y)
    }
  }
  for (const link of links) {
    const points = routes[link.id]
    const source = boxes.find(box => box.id === link.source)
    const target = boxes.find(box => box.id === link.target)
    assert.deepEqual(points[0], [source.x + source.width, source.y + portHeight[link.sourceHandle]])
    assert.deepEqual(points.at(-1), [target.x, target.y + portHeight[link.targetHandle]])
    // The arrow marker follows the last control point, which must sit left of the handle.
    const path = splinePath(points, {
      sourceX: source.x + source.width, sourceY: source.y + portHeight[link.sourceHandle],
      targetX: target.x, targetY: target.y + portHeight[link.targetHandle],
    })
    const [, c2x, c2y, endX, endY] = path.match(/(-?[\d.]+),(-?[\d.]+) (-?[\d.]+),(-?[\d.]+) (-?[\d.]+),(-?[\d.]+)$/).map(Number)
    assert.ok(endX - c2x >= .5 && Math.abs(endY - c2y) < .11, `Cable ${link.id} ends without a level arrow tangent`)
    for (let i = 0; i + 3 < points.length; i += 3) {
      for (let step = 1; step < 16; step++) {
        const t = step / 16, s = 1 - t
        const cubic = axis => s ** 3 * points[i][axis] + 3 * s ** 2 * t * points[i + 1][axis] +
          3 * s * t ** 2 * points[i + 2][axis] + t ** 3 * points[i + 3][axis]
        const x = cubic(0), y = cubic(1)
        assert.ok(!boxes.some(b => x > b.x + 1 && x < b.x + b.width - 1 && y > b.y + 1 && y < b.y + b.height - 1),
          `Cable ${link.id} enters a panel at ${x}, ${y}`)
      }
    }
  }
})

test('keeps the live arrow tangent at the handle and releases a route when a card is dragged', () => {
  const points = [[0, 0], [0, 0], [20, 0], [50, 0], [80, 0], [100, 0], [100, 0]]
  const sockets = { sourceX: 6, sourceY: 1, targetX: 94, targetY: 1 }
  assert.equal(splinePath(points, sockets), 'M 6,1 C 6,1 23.6,1 50,1 76.4,1 76.4,1 94,1')
  assert.equal(splinePath(points, { ...sockets, targetX: 250 }), null)
})

test('gives the arrow a direction when ELK parks the last controls on the endpoint', () => {
  const points = [[0, 0], [0, 0], [0, 0], [20, 0], [40, 0], [60, 0], [85, 0], [100, 0], [100, 0], [100, 0]]
  const sockets = { sourceX: 0, sourceY: 0, targetX: 100, targetY: 0 }
  // The 15px run into the handle keeps its line and gains a 5px end tangent.
  assert.equal(splinePath(points, sockets), 'M 0,0 C 0,0 0,0 20,0 40,0 60,0 85,0 90,0 95,0 100,0')
  // A run shorter than the tolerance has no direction to give.
  assert.equal(splinePath([[0, 0], [50, 0], [99, 0], [100, 0], [100, 0], [100, 0]], sockets), null)
})
