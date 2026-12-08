import assert from 'node:assert/strict'
import test from 'node:test'
import { clipJson, formatJson } from '../web/src/json.js'

test('formats payload arguments that arrive parsed or as a JSON string', () => {
  assert.equal(formatJson({ code: "print('你好')" }), '{\n  "code": "print(\'你好\')"\n}')
  assert.equal(formatJson('{"code":"print(1)"}'), '{\n  "code": "print(1)"\n}')
  assert.equal(formatJson('ls -la'), 'ls -la')
  assert.equal(formatJson(''), '')
  assert.equal(formatJson(undefined), '')
  assert.equal(formatJson(null), 'null')
})

test('clips a JSON preview at token boundaries', () => {
  assert.deepEqual(clipJson('{"a": 1}', 100), { text: '{"a": 1}', truncated: false })
  assert.deepEqual(clipJson('{"a": 1, "b": 2}', 10), { text: '{"a": 1,', truncated: true })
  assert.deepEqual(clipJson('{"code": "print(1)"}', 18), { text: '{"code": "print(1)', truncated: true })
  assert.deepEqual(clipJson('{"n": 123456789}', 10), { text: '{"n":', truncated: true })
  assert.deepEqual(clipJson('{"a": "abcdefgh\\n"}', 16), { text: '{"a": "abcdefgh', truncated: true })
})
