import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTokenLimit } from '../web/src/stores/tokenLimit.js'

test('token counts normalize without floating point rounding', () => {
  for (const [input, expected] of [['872K', 872000], ['128k', 128000], ['1.5M', 1500000],
    ['0.000001m', 1], ['1,000,000', 1000000], ['1,234.567K', 1234567], [42, 42]]) {
    assert.equal(parseTokenLimit(input), expected)
  }
  for (const input of ['', '1B', '1,2', '1e3', '0', '-1', '1.2', '0.0001K', '9007199254740992']) {
    assert.equal(parseTokenLimit(input), null)
  }
})
