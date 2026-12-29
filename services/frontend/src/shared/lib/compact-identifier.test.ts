import { expect, test } from 'bun:test'
import { compactIdentifier, compactUuidLabel } from './compact-identifier'

test('IDs show four characters at each end only when that saves space', () => {
  expect(compactIdentifier('f7639316-558f-4500-be67-f77cca5636e4')).toBe('f763…36e4')
  expect(compactIdentifier('0123456789')).toBe('0123…6789')
  expect(compactIdentifier('123456789')).toBe('123456789')
  expect(compactIdentifier('42')).toBe('42')
  expect(compactIdentifier('')).toBe('')
})

test('mixed display labels keep names and notes intact', () => {
  expect(compactUuidLabel('F7639316-558F-4500-BE67-F77CCA5636E4')).toBe('F763…36E4')
  expect(compactUuidLabel('Тестовый сервер 1')).toBe('Тестовый сервер 1')
})
