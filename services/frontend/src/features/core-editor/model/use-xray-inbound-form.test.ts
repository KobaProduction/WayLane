import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getInboundFormCapabilities, type Inbound, type Profile } from '@waylane/xray-config-kit'
import type { SetValueConfig } from 'react-hook-form'
import { hydrateFocusedXrayInboundForm, reseedXrayInboundSecurity, reseedXrayInboundTransport } from './use-xray-inbound-form'

function xhttpFixture() {
  const caps = getInboundFormCapabilities()
  const row = {
    protocol: 'vless', tag: 'local-example',
    transport: { type: 'xhttp', headerConfig: { local: true }, extra: { sessionIDKey: 'fixture' } },
    security: { type: 'none' },
  } as unknown as Inbound
  return {
    row,
    caps: {
      ...caps,
      transportSettingsFieldOrderByType: { ...caps.transportSettingsFieldOrderByType, xhttp: ['headerConfig', 'notInSchema', 'sessionIDKey'] },
      transportSettingsFieldDefinitions: { ...caps.transportSettingsFieldDefinitions, xhttp: {
        headerConfig: { json: 'headerConfig', go: 'HeaderConfig', type: 'json.RawMessage' },
        sessionIDKey: { json: 'sessionIDKey', go: 'SessionIDKey', type: 'string' },
      } },
    },
  }
}

function reseedPort(rawValue?: string) {
  const writes: { name: string; value: string; options: SetValueConfig | undefined }[] = []
  const form = {
    getValues: (name: string) => name === 'tr_headerConfig' ? rawValue : undefined,
    setValue: (name: string, value: string, options?: SetValueConfig) => { writes.push({ name, value, options }) },
  }
  return { form, writes }
}

const reseedOptions = { shouldValidate: false, shouldDirty: false }

test('a stream choice does not rewrite a nonblank raw add draft; edit reseeds from saved transport', () => {
  const { row, caps } = xhttpFixture()
  const working = reseedPort('{ incomplete JSON remains in the field')
  reseedXrayInboundTransport(working.form, row, caps, 'add')
  assert.deepEqual(working.writes, [{ name: 'tr_sessionIDKey', value: 'fixture', options: reseedOptions }])

  const edit = reseedPort('stale text')
  reseedXrayInboundTransport(edit.form, row, caps, 'edit')
  assert.deepEqual(edit.writes.map(write => [write.name, write.options]), [
    ['tr_headerConfig', reseedOptions], ['tr_sessionIDKey', reseedOptions],
  ])
  assert.deepEqual(JSON.parse(edit.writes[0].value), { local: true })
})

test('normalizing an empty raw add field preserves clean/nonvalidating reseed options', () => {
  const { row, caps } = xhttpFixture()
  const blank = reseedPort('  ')
  reseedXrayInboundTransport(blank.form, row, caps, 'add')
  assert.deepEqual(blank.writes, [
    { name: 'tr_headerConfig', value: '', options: reseedOptions },
    { name: 'tr_sessionIDKey', value: 'fixture', options: reseedOptions },
  ])
})

test('security reseeding uses the same legacy REALITY xver projection without triggering validation', () => {
  const original = getInboundFormCapabilities()
  const caps = { ...original, securityFieldDefinitions: {}, securityFieldOrderByType: { reality: [] } }
  const row = { protocol: 'vless', security: { type: 'reality', xver: 1 } } as unknown as Inbound
  const fixture = reseedPort()
  reseedXrayInboundSecurity(fixture.form, row, caps)
  assert.deepEqual(fixture.writes, [{ name: 'sec_xver', value: '1', options: reseedOptions }])
})

function focusedWireguardFixture() {
  const model = (mtu: number) => ({ protocol: 'wireguard', tag: 'fixture', mtu }) as unknown as Inbound
  const profile = { inbounds: [model(1420), model(1380)] } as Profile
  const formRowKeyRef: { current: string | null } = { current: 'edit:0' }
  const resets: { values: unknown; options: unknown }[] = []
  const validation: unknown[] = []
  const form: Parameters<typeof hydrateFocusedXrayInboundForm>[0]['form'] = {
    getValues: key => key === 'wgMtu' ? 'typed-invalid' : '',
    getFieldState: key => ({ error: key === 'wgMtu' ? { type: 'manual' } : undefined }),
    reset: (values, options) => { resets.push({ values, options }) },
    trigger: async names => { validation.push(names); return false },
  }
  const input = {
    form, formRowKeyRef, caps: getInboundFormCapabilities(), profileRef: { current: profile },
    dialogMode: 'edit' as const, detailOpen: true, draftInbound: null, realityPresetId: undefined, selected: 0,
  }
  return { input, resets, validation, formRowKeyRef }
}

test('reseed retains WireGuard text and re-triggers only its pending error on the same row', () => {
  const { input, resets, validation } = focusedWireguardFixture()
  hydrateFocusedXrayInboundForm(input)
  assert.equal((resets[0].values as Record<string, unknown>).wgMtu, 'typed-invalid')
  assert.deepEqual(resets[0].options, { keepErrors: false, keepTouched: false, keepDirty: false })
  assert.deepEqual(validation, [['wgMtu']])
  hydrateFocusedXrayInboundForm({ ...input, selected: 1 })
  assert.equal((resets[1].values as Record<string, unknown>).wgMtu, '1380')
  assert.equal(validation.length, 1)
})

test('closing the form clears the row identity without resetting or validating the fields', () => {
  const { input, resets, validation, formRowKeyRef } = focusedWireguardFixture()
  hydrateFocusedXrayInboundForm({ ...input, detailOpen: false })
  assert.equal(formRowKeyRef.current, null)
  assert.equal(resets.length, 0)
  assert.equal(validation.length, 0)
  hydrateFocusedXrayInboundForm(input)
  assert.equal((resets[0].values as Record<string, unknown>).wgMtu, '1420')
  assert.deepEqual(validation, [])
})
