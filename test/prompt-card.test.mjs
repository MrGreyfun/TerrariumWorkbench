import assert from 'node:assert/strict'
import test from 'node:test'
import { cardActions, progressPercent, promptResult, selectedOptions } from '../web/src/stores/promptCard.js'

const action = (id, label, style) => ({ id, label, ...(style ? { style } : {}) })

test('keeps a few short choices as a row of buttons', () => {
  const { stacked, items } = cardActions([
    action('yes', 'Yes', 'primary'), action('no', 'No', 'danger'), action('docs', 'Docs', 'link'),
  ])
  assert.equal(stacked, false)
  assert.deepEqual(items.map(item => [item.id, item.label, item.style, item.index]), [
    ['yes', 'Yes', 'primary', 1], ['no', 'No', 'danger', 2], ['docs', 'Docs', 'link', 3],
  ])
  assert.equal(items[2].title, 'Docs')
})

test('stacks choices whose labels are long, counting wide characters double', () => {
  assert.equal(cardActions([action('a', 'A short one'), action('b', 'x'.repeat(29))]).stacked, true)
  assert.equal(cardActions([action('a', 'A short one'), action('b', 'x'.repeat(28))]).stacked, false)
  // Fourteen Chinese characters fit a row; fifteen do not.
  assert.equal(cardActions([action('a', '这是一个中等长度的选项文本用'), action('b', 'No')]).stacked, false)
  assert.equal(cardActions([action('a', '这是一个中等长度的选项文本用来'), action('b', 'No')]).stacked, true)
})

test('stacks more than four choices and numbers every row', () => {
  const { stacked, items } = cardActions(Array.from({ length: 5 }, (_, index) => action(`c${index}`, `Choice ${index}`)))
  assert.equal(stacked, true)
  assert.deepEqual(items.map(item => item.index), [1, 2, 3, 4, 5])
})

test('falls back to the action id and to secondary for a choice without a label or style', () => {
  assert.deepEqual(cardActions([{ id: 'approve' }]).items, [
    { id: 'approve', label: 'approve', style: 'secondary', url: undefined, index: 1, title: 'approve' },
  ])
  assert.deepEqual(cardActions(undefined), { stacked: false, items: [] })
})

test('keeps the chosen action on a resolved card and the typed text on a resolved question', () => {
  const spec = { title: 'Pick', actions: [{ id: 'yes', label: 'Yes' }, { id: 'long', label: 'A long label' }] }
  assert.deepEqual(promptResult({ kind: 'card', state: 'replied', spec, reply: { actionId: 'long', values: {} } }), { status: '', choice: 'A long label' })
  // The log keeps the action id; an action the card no longer lists falls back to it.
  assert.deepEqual(promptResult({ kind: 'card', state: 'replied', spec, reply: { actionId: 'gone', values: {} } }), { status: '', choice: 'gone' })
  assert.deepEqual(promptResult({ kind: 'ask_text', state: 'replied', spec: { prompt: 'Q' }, reply: { actionId: 'submit', values: { text: 'blue' } } }), { status: '', choice: 'blue' })
})

test('names the state that ended a prompt without a choice', () => {
  const card = { kind: 'card', spec: { actions: [{ id: 'yes', label: 'Yes' }] } }
  assert.deepEqual(promptResult({ ...card, state: 'replied', reply: { actionId: 'cancel', values: {} } }), { status: 'Cancelled', choice: '' })
  assert.deepEqual(promptResult({ ...card, state: 'replied', reply: null }), { status: 'Answered', choice: '' })
  assert.deepEqual(promptResult({ ...card, state: 'timeout' }), { status: 'Timed out', choice: '' })
  assert.deepEqual(promptResult({ ...card, state: 'superseded' }), { status: 'Answered elsewhere', choice: '' })
  assert.deepEqual(promptResult({ ...card, state: 'closed', interactive: true }), { status: 'No longer waiting', choice: '' })
  assert.deepEqual(promptResult({ ...card, state: 'shown', interactive: false }), { status: '', choice: '' })
  assert.deepEqual(promptResult({ ...card, state: 'pending', interactive: true }), { status: '', choice: '' })
})

test('keeps valid selection defaults and drops choices removed by a patch', () => {
  const options = [{ id: 'small', label: 'Small' }, { id: 'large', label: 'Large' }]
  assert.equal(selectedOptions({ options, default: 'small' }), 'small')
  assert.equal(selectedOptions({ options, default: 'missing' }), '')
  assert.deepEqual(selectedOptions({ options, multi: true, default: ['large', 'missing'] }), ['large'])
  assert.deepEqual(selectedOptions({ options, multi: true, default: ['large'] }, []), [])
  assert.equal(promptResult({ kind: 'selection', state: 'replied', spec: { options }, reply: { values: { selected: ['small', 'large'] } } }).choice, 'Small, Large')
})

test('handles progress with and without a known total', () => {
  assert.equal(progressPercent({ value: 0, max: 10 }), 0)
  assert.equal(progressPercent({ value: 2, max: 3 }), 67)
  assert.equal(progressPercent({ value: 4, max: 3 }), 100)
  assert.equal(progressPercent({ value: 4, max: 3, indeterminate: true }), undefined)
  assert.equal(progressPercent({ complete: true }), 100)
})
