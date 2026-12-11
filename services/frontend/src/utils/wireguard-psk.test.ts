import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateWireGuardPresharedKey } from './wireguard'

test('WireGuard PSK generator returns canonical 32-byte cryptographic keys', () => {
  const generated = Array.from({ length: 10 }, generateWireGuardPresharedKey)
  assert.equal(new Set(generated).size, generated.length)
  for (const encoded of generated) {
    assert.match(encoded, /^[A-Za-z0-9+/]{43}=$/)
    assert.equal(Buffer.from(encoded, 'base64').length, 32)
    assert.equal(Buffer.from(encoded, 'base64').toString('base64'), encoded)
  }
})
