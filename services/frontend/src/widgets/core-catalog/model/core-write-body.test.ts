import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreConfigFormSchema } from '@/entities/core-config'
import { coreWriteBody } from './core-write-body'

const form = { name: ' Example ', config: '{}', fallback_id: ['fb'], excluded_inbound_ids: ['skip'] }
test('numeric saves keep Xray inbound tags and the form rejects standalone engines', () => {
  const values = coreConfigFormSchema.parse({ ...form, type: 'xray' })
  const doc = { inbounds: [] }
  assert.deepEqual(coreWriteBody(values, doc), { name: 'Example', type: 'xray', config: doc,
    fallbacks_inbound_tags: ['fb'], exclude_inbound_tags: ['skip'] })
  for (const type of ['wg', 'singbox', 'mtproto']) {
    assert.equal(coreConfigFormSchema.safeParse({ ...form, type }).success, false)
  }
})
