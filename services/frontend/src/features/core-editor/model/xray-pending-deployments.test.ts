import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blocksXrayDeployment, type XrayDeployIntent } from './xray-assignment-contract'
import { clearTerminalPin, pendingScope, readPending, reservePin } from './xray-pending-deployments'

const node = '00000000-0000-4000-8000-000000000001'
const scope = pendingScope('actor-1', 17)
const intent: XrayDeployIntent = { nodeUuid: node, coreId: 17, generation: 4, revision: 9, intendedGeneration: 5, displayName: 'not persisted' }

function memoryStorage() {
  const values = new Map<string, string>()
  return { get length() { return values.size }, key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) } }
}

async function withStorage(check: (storage: ReturnType<typeof memoryStorage>) => Promise<void>) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = memoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  const locks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_key: string, _mode: unknown, fn: () => unknown) => fn() } })
  try { await check(storage) } finally {
    if (locks) Object.defineProperty(navigator, 'locks', locks)
    else Reflect.deleteProperty(navigator, 'locks')
    if (before) Object.defineProperty(globalThis, 'localStorage', before)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

test('reopen keeps the same operation and stores only non-secret revision and generation metadata', () => withStorage(async storage => {
  const pin = await reservePin(scope, intent)
  assert.ok(pin)
  assert.deepEqual(JSON.parse(storage.getItem(scope + node)!), { operationId: pin.operationId, revision: 9, generation: 4 })
  assert.equal(readPending(scope, 17)[node]?.operationId, pin.operationId)
  assert.equal(blocksXrayDeployment(readPending(scope, 17)[node]), true)
  assert.equal(await reservePin(scope, intent), null)
  assert.equal(readPending(pendingScope('actor-2', 17), 17)[node], undefined)
  await clearTerminalPin(scope, { ...pin, operationId: crypto.randomUUID(), status: 'applied' })
  assert.equal(readPending(scope, 17)[node]?.operationId, pin.operationId)
  await clearTerminalPin(scope, { ...pin, status: 'applied' })
  const next = await reservePin(scope, intent)
  assert.ok(next)
  assert.notEqual(next.operationId, pin.operationId)
  await clearTerminalPin(scope, { ...pin, status: 'applied' })
  assert.equal(readPending(scope, 17)[node]?.operationId, next.operationId)
}))

test('malformed, incomplete and oversized records never re-arm or issue a new operation', () => withStorage(async storage => {
  for (const raw of ['{', 'null', '{}', 'x'.repeat(300), '{"operationId":"invalid","generation":1,"revision":1}']) {
    storage.setItem(scope + node, raw)
    const result = readPending(scope, 17)[node]
    assert.equal(result?.status, 'invalidPin')
    assert.equal(blocksXrayDeployment(result), true)
    assert.equal(await reservePin(scope, intent), null)
    assert.equal(storage.getItem(scope + node), raw)
  }
}))

test('reservation failure is fail-closed when storage throws or cannot retain a write', () => withStorage(async storage => {
  storage.setItem = () => { throw new Error('quota') }
  assert.equal(await reservePin(scope, intent), null)
  storage.setItem = () => {}
  assert.equal(await reservePin(scope, intent), null)
}))
