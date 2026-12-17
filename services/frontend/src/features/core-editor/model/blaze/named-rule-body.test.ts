import assert from 'node:assert/strict'
import test from 'node:test'
import { referenceChange, referenceChoices, ruleSetBodyId } from './named-rule-body.ts'

const rule = { kind: 'domain', index: 0 }
const ref = (name: string, index: number) => ({ kind: 'reference', index, reference: name })
const body = (name: string, rules: { kind: string; index: number; reference?: string }[] = []) =>
  ({ name, scope: 'rule_sets' as const, editable: true, rules })
const owner = body('outer', [rule, ref('beta', 1)])
const owners = [owner, body('beta'), body('gamma'), body('nested', [ref('outer', 0)]), { ...body('opaque'), editable: false }]

test('rule-set body options exclude self, cycles and protected owners', () => {
  assert.deepEqual(referenceChoices(owner, owners), ['beta', 'gamma'])
  assert.notEqual(ruleSetBodyId('a', 'b:c'), ruleSetBodyId('a:b', 'c'))
})

test('inserting by position and replacing only references never carries inline match data', () => {
  assert.deepEqual(referenceChange(owner, owners, 'insert:1', 'gamma'), {
    operation: 'native_rule_insert_reference', scope: 'rule_sets', name: 'outer', index: 1, reference: 'gamma',
  })
  assert.equal(referenceChange(owner, owners, 'replace:1', 'gamma')?.operation, 'native_rule_replace_reference')
  assert.equal(referenceChange(owner, owners, 'replace:0', 'gamma'), null)
  assert.equal(referenceChange(owner, owners, 'replace:1', 'beta'), null)
  assert.equal(referenceChange(owner, owners, 'insert:4', 'gamma'), null)
  assert.equal(referenceChange(owner, owners, 'insert:0', 'nested'), null)
  assert.equal(referenceChange({ ...owner }, owners, 'insert:1', 'gamma'), null)
  assert.equal(owner.rules.length, 2)
})
