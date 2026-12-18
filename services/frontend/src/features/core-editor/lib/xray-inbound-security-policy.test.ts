import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowsInboundRealityKeyActions, showInboundGenericSecurityField } from './xray-inbound-security-policy'

test('a confirmed REALITY binding or managed mode hides the same private-material controls', () => {
  const keyFields = ['privateKey', 'publicKey', 'shortId', 'shortIds', 'mldsa65Seed', 'mldsa65Verify']
  for (const field of keyFields) {
    assert.equal(showInboundGenericSecurityField('reality', field, 'vless', 'manual', undefined), true)
    assert.equal(showInboundGenericSecurityField('reality', field, 'vless', 'manual', 'test-preset'), false)
    assert.equal(showInboundGenericSecurityField('reality', field, 'vless', 'preset', undefined), false)
  }
  assert.equal(showInboundGenericSecurityField('reality', 'serverNames', 'vless', 'preset', 'test-preset'), true)
  assert.equal(allowsInboundRealityKeyActions('manual', undefined), true)
  assert.equal(allowsInboundRealityKeyActions('manual', 'test-preset'), false)
  assert.equal(allowsInboundRealityKeyActions('preset', undefined), false)
})

test('TLS field groups retain protocol-specific ownership and the dedicated ECH control', () => {
  assert.equal(showInboundGenericSecurityField('tls', 'alpn', 'masque', 'manual', undefined), false)
  for (const field of ['minVersion', 'maxVersion']) {
    assert.equal(showInboundGenericSecurityField('tls', field, 'hysteria', 'manual', undefined), false)
    assert.equal(showInboundGenericSecurityField('tls', field, 'vless', 'manual', undefined), true)
  }
  for (const field of ['echServerKeys', 'echConfigList', 'echForceQuery']) {
    assert.equal(showInboundGenericSecurityField('tls', field, 'vless', 'manual', undefined), false)
  }
  assert.equal(showInboundGenericSecurityField('tls', 'echSockopt', 'vless', 'manual', undefined), true)
})
