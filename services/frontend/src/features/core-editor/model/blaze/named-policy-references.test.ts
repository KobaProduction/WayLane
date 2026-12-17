import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { NamedPolicyReferences } from '../../ui/blaze/named-policy-references'
import { canEditNamedPolicyReferences, canUseNamedPolicyDraft, movePolicyReference, namedPolicyReferencePatch } from './named-policy-references'

const refs = ['primary', 'regional', 'fallback']
const purePolicy = { section: 'routing', count: refs.length, references: refs } as const

test('neighbor movement swaps exactly two refs and never mutates the saved policy order', () => {
  const change = movePolicyReference(refs, 1, -1, false)!
  assert.deepEqual(change.ordered, ['regional', 'primary', 'fallback'])
  assert.deepEqual(refs, ['primary', 'regional', 'fallback'])
  assert.equal(change.moved, 'regional')
  assert.equal(change.destination, 0)
  assert.equal(change.focusDirection, 1, 'focus switches direction at its new boundary')
  assert.deepEqual(movePolicyReference(refs, 0, 1, false)?.ordered, ['regional', 'primary', 'fallback'])
  assert.deepEqual(movePolicyReference(['repeat', 'other', 'repeat'], 0, 1, false)?.ordered, ['other', 'repeat', 'repeat'])
})

test('out-of-range, noninteger, unauthorized and no-neighbor movement leave the draft alone', () => {
  assert.equal(movePolicyReference(refs, 0, -1, false), null)
  assert.equal(movePolicyReference(refs, refs.length - 1, 1, false), null)
  assert.equal(movePolicyReference(refs, -1, 1, false), null)
  assert.equal(movePolicyReference(refs, 1.5, 1, false), null)
  assert.equal(movePolicyReference(refs, 1, -1, true), null)
  assert.equal(movePolicyReference(['alone'], 0, 1, false), null)
  assert.equal(movePolicyReference([], 0, -1, false), null)
})

test('only an authorized exact revision may stage; mixed, unknown and non-policy-set drafts omit references', () => {
  const open = canUseNamedPolicyDraft(true, 7, 7)
  const moved = movePolicyReference(refs, 2, -1, false)!.ordered
  assert.deepEqual(namedPolicyReferencePatch(open, 'policy_set', purePolicy, moved), { references: ['primary', 'fallback', 'regional'] })
  assert.notStrictEqual(namedPolicyReferencePatch(open, 'policy_set', purePolicy, moved).references, moved)
  for (const unusable of [
    canUseNamedPolicyDraft(false, 7, 7), canUseNamedPolicyDraft(true, 7, 8), canUseNamedPolicyDraft(true, undefined, 7),
    canUseNamedPolicyDraft(true, 0, 0), canUseNamedPolicyDraft(true, NaN, NaN),
  ]) assert.deepEqual(namedPolicyReferencePatch(unusable, 'policy_set', purePolicy, moved), {})
  const mixed = { ...purePolicy, count: 4 }
  const unknown = { ...purePolicy, references: null as unknown as string[] }
  assert.equal(canEditNamedPolicyReferences(mixed), false)
  assert.equal(canEditNamedPolicyReferences(unknown), false)
  assert.deepEqual(namedPolicyReferencePatch(open, 'policy_set', mixed, moved), {})
  assert.deepEqual(namedPolicyReferencePatch(open, 'policy_set', unknown, moved), {})
  assert.deepEqual(namedPolicyReferencePatch(open, 'policy_set', { ...purePolicy, section: 'rule_sets' }, moved), {})
  assert.deepEqual(namedPolicyReferencePatch(open, 'policy_link', purePolicy, moved), {})
})

function ariaButton(html: string, label: string) {
  return html.match(/<button[^>]*>/g)?.find(fragment => fragment.includes(`aria-label="${label}"`))
}

test('reorder controls have native button type, names and disabled boundaries and keep a polite live region', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } } })
  const render = (disabled: boolean) => renderToStaticMarkup(createElement(I18nextProvider, {
    i18n, children: createElement(NamedPolicyReferences, {
      references: refs, available: [], disabled, onChange: () => assert.fail('render must not change draft'),
    }),
  }))
  const html = render(false)
  assert.match(ariaButton(html, 'Move primary up') ?? '', /type="button".*disabled=""/)
  assert.ok(ariaButton(html, 'Move primary down')?.includes('type="button"'))
  assert.ok(!ariaButton(html, 'Move primary down')?.includes('disabled=""'))
  assert.match(ariaButton(html, 'Move fallback down') ?? '', /disabled=""/)
  assert.match(html, /role="status" aria-live="polite"/)
  const blocked = render(true)
  assert.match(ariaButton(blocked, 'Move regional up') ?? '', /disabled=""/)
  assert.match(ariaButton(blocked, 'Move regional down') ?? '', /disabled=""/)
})

test('visual reorder only mutates local refs until an authorized existing policy_set stage', () => {
  const policyView = readFileSync('src/features/core-editor/ui/blaze/named-policies.tsx', 'utf8')
  const referenceView = readFileSync('src/features/core-editor/ui/blaze/named-policy-references.tsx', 'utf8')
  assert.match(policyView, /setDialog\(\{ operation, item, revision: graph\.revision \}\)/)
  assert.match(policyView, /editRefs && <NamedPolicyReferences/)
  assert.match(policyView, /onChange=\{setRefs\}/)
  assert.match(policyView, /namedPolicyReferencePatch\(usable, dialog\.operation, dialog\.item, refs\)/)
  assert.match(referenceView, /target\.current = next/)
  assert.match(referenceView, /:not\(:disabled\).*\?\.focus/)
  assert.equal(referenceView.includes('/api/'), false)
})
