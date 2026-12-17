import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatErrorDetail, getErrorMessage, getErrorStatus } from './error-utils'
import { formatClientInfo, parseUserAgent } from './userAgentParser'
import { reducer } from './use-toast'
import { getDateRangeFromShortcut } from './timeShortcutUtils'
import { normalizeDatePickerValueForSubmit, toDatePickerDisplayDate } from './datePickerUtils'

test('client detection keeps matched-version extraction, overlap order, and fallback labels', () => {
  const v2ray = parseUserAgent('v2rayNG/1.2.3 Chrome Android')
  assert.deepEqual(v2ray, { name: 'v2rayNG', version: '1.2.3', isKnownClient: true, iconType: 'mobile' })
  assert.equal(formatClientInfo(v2ray), 'v2rayNG 1.2.3')
  assert.equal(parseUserAgent('Chrome/120 Safari Edge Android TV').name, 'Chrome')
  assert.equal(parseUserAgent('AppleTV Android TV').platform, 'Apple TV')
  assert.equal(parseUserAgent('Android TV Android').platform, 'Android TV')
  assert.equal(parseUserAgent('MyClient/2.0').name, 'MyClient')
  assert.equal(formatClientInfo(parseUserAgent('-unrecognized')), 'Unknown client')
})

test('error details preserve field nesting, falsy handling, and response precedence', () => {
  assert.equal(formatErrorDetail([{ field: false }, 0, 'next', true]), 'field\nnext\ntrue')
  assert.equal(formatErrorDetail({ outer: { inner: 'problem' } }), 'outer: inner: problem')
  assert.equal(getErrorMessage({
    data: { message: 'data message' },
    response: { _data: { detail: 'wire detail' }, data: { detail: 'fallback detail' } },
    message: 'last choice',
  }), 'wire detail')
  assert.equal(getErrorMessage({ message: '' }), '')
  assert.equal(getErrorStatus({ status: '401', statusCode: 403, response: { status: 401 } }), 403)
})

test('the toast reducer adds only the newest toast and never edits the input', () => {
  const originalToast = { id: 'existing', title: 'old', open: true }
  const initial = { toasts: [originalToast] }
  const newestToast = { id: 'newest', title: 'new', open: true }
  const added = reducer(initial, { type: 'ADD_TOAST', toast: newestToast })
  const updated = reducer(added, { type: 'UPDATE_TOAST', toast: { id: 'newest', title: 'updated' } })
  assert.deepEqual(initial.toasts, [originalToast])
  assert.deepEqual(added.toasts, [newestToast])
  assert.deepEqual(updated.toasts, [{ ...newestToast, title: 'updated' }])
  assert.deepEqual(reducer(updated, { type: 'REMOVE_TOAST', toastId: 'other' }).toasts, updated.toasts)
  assert.deepEqual(reducer(updated, { type: 'REMOVE_TOAST' }).toasts, [])
})

test('date shortcuts distinguish an elapsed hour from an inclusive calendar range', () => {
  const now = new Date(2026, 5, 15, 14, 30)
  const hour = getDateRangeFromShortcut(' 1h ', now)
  assert.equal(hour?.to, now)
  assert.equal(hour?.from?.getTime(), now.getTime() - 3_600_000)
  const days = getDateRangeFromShortcut('3d', now)
  assert.equal(days?.from?.getTime(), new Date(2026, 5, 13).getTime())
  assert.equal(days?.to?.getTime(), new Date(2026, 5, 15, 23, 59, 59, 999).getTime())
  assert.equal(getDateRangeFromShortcut(' ALL ', now)?.from?.getTime(), new Date(2000, 0, 1).getTime())
  assert.equal(getDateRangeFromShortcut('1H', now), undefined)
})

test('date-picker distinguishes blank submission from missing or invalid values', () => {
  const invalidDate = new Date(Number.NaN)
  assert.equal(toDatePickerDisplayDate(invalidDate), invalidDate)
  assert.equal(toDatePickerDisplayDate('not a date'), null)
  assert.equal(normalizeDatePickerValueForSubmit(' '), 0)
  assert.equal(normalizeDatePickerValueForSubmit(null), undefined)
  assert.equal(normalizeDatePickerValueForSubmit(invalidDate), undefined)
})
