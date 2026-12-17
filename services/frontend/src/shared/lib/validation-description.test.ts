import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { validationDescription } from './validation-description'

test('validation descriptions retain nested object and array paths across HTTP clients', () => {
  const data = { detail: { items: [{ url: 'Invalid' }], limit: 'Too large' } }
  for (const error of [{ data }, { response: { data } }, { response: { _data: data } }]) {
    assert.equal(validationDescription(error), 'items[0].url: Invalid, limit: Too large')
  }
})

test('validation description prefers a detail over the generic exception message', () => {
  assert.equal(validationDescription({ message: 'Fetch failed', data: { detail: 'Try again' } }), 'Try again')
  assert.equal(validationDescription(new Error('Offline')), 'Offline')
  assert.equal(validationDescription({ data: { detail: {} } }), undefined)
  assert.equal(validationDescription(null), undefined)
})
