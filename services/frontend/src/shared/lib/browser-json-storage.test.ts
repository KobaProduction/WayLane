import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBestEffortLocalJson, writeBestEffortLocalJson } from './browser-json-storage'

type StorageStub = Pick<Storage, 'getItem' | 'setItem'>
type StorageMode = StorageStub | 'missing' | 'blocked'

function withSyntheticStorage(storage: StorageMode, check: () => void): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  try {
    const descriptor = storage === 'blocked'
      ? { get: () => { throw new Error('Storage access denied') } }
      : { value: storage === 'missing' ? undefined : storage }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor })
    check()
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

function withMemoryStorage(check: (values: Map<string, string>) => void): void {
  const values = new Map<string, string>()
  withSyntheticStorage({
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) },
  }, () => check(values))
}

test('keeps cache keys, JSON shape, and omission of undefined properties', () => {
  withMemoryStorage(values => {
    const value = { version: '5.5.0', url: '/release', timestamp: 42, notSerialized: undefined }
    writeBestEffortLocalJson('release-cache', value)
    assert.equal(values.get('release-cache'), '{"version":"5.5.0","url":"/release","timestamp":42}')
    assert.deepEqual(readBestEffortLocalJson('release-cache'), { version: '5.5.0', url: '/release', timestamp: 42 })
    assert.deepEqual([...values.keys()], ['release-cache'])
  })
})

test('returns null for missing, empty or malformed JSON and leaves valid values unvalidated', () => {
  withMemoryStorage(values => {
    for (const raw of [undefined, '', '{invalid', 'undefined', 'null']) {
      if (raw === undefined) values.delete('cache')
      else values.set('cache', raw)
      assert.equal(readBestEffortLocalJson('cache'), null)
    }
    values.set('cache', 'false')
    assert.equal(readBestEffortLocalJson('cache'), false)
    values.set('cache', '[]')
    assert.deepEqual(readBestEffortLocalJson('cache'), [])
  })
})

test('storage access and operations can fail, including without a browser', () => {
  const unavailable = () => { throw new Error('Storage operation denied') }
  for (const mode of ['missing', 'blocked', { getItem: unavailable, setItem: unavailable }] as const) {
    withSyntheticStorage(mode, () => {
      assert.equal(readBestEffortLocalJson('cache'), null)
      assert.doesNotThrow(() => writeBestEffortLocalJson('cache', { version: 'app' }))
    })
  }
})

test('failed JSON serialization leaves any existing cache entry intact', () => {
  withMemoryStorage(values => {
    values.set('cache', '{"version":"before"}')
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    assert.doesNotThrow(() => writeBestEffortLocalJson('cache', cyclic))
    assert.equal(values.get('cache'), '{"version":"before"}')
  })
})
