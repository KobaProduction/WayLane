import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CoreEditorSelect } from '../shared/core-editor-select'
import { referenceChange, referenceChoices, type NamedRuleOwner } from '../../model/blaze/named-rule-body'
import type { BlazeRuleChange } from '../../lib/blaze-document-draft'

type Props = {
  owner: NamedRuleOwner; owners: NamedRuleOwner[]; ready: boolean
  stage: (change: BlazeRuleChange) => Promise<void>
}

function referencePositionOptions(owner: NamedRuleOwner, tr: (key: string) => string) {
  const full = owner.rules.length >= 64
  const tail = { value: 'insert:' + owner.rules.length, label: tr('ruleReferenceAtEnd'), disabled: full }
  const before = owner.rules.flatMap(row => [
    { value: 'insert:' + row.index, label: tr('ruleReferenceBefore') + ' ' + (row.index + 1), disabled: full },
    ...(row.kind === 'reference' ? [{ value: 'replace:' + row.index, label: tr('ruleReferenceReplace') + ' ' + (row.index + 1) }] : []),
  ])
  return [tail, ...before]
}

export function NamedRuleBodyReference({ owner, owners, ready, stage }: Props) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [draft, setDraft] = useState<{ owner: NamedRuleOwner; position: string } | null>(null)
  if (!owner.scope || !owner.editable) return null
  const choices = referenceChoices(owner, owners)
  if (!choices.length) return null
  const addPosition = 'insert:' + owner.rules.length
  const firstRef = owner.rules.find(row => row.kind === 'reference')
  const initialPosition = owner.rules.length < 64 ? addPosition : firstRef ? 'replace:' + firstRef.index : ''
  const position = !draft ? initialPosition : draft.owner === owner ? draft.position : ''
  const currentReference = position.startsWith('replace:') ? owner.rules[Number(position.slice(8))]?.reference : undefined
  async function pick(reference: string) {
    const change = referenceChange(owner, owners, position, reference)
    if (ready && change) await stage(change)
  }
  return <div className="grid gap-2 sm:grid-cols-2">
    <CoreEditorSelect label={tr('ruleReferencePosition')} value={position} disabled={!ready}
      onValueChange={value => setDraft({ owner, position: value })}
      options={referencePositionOptions(owner, tr)} />
    <CoreEditorSelect label={tr('ruleReferenceStage')} disabled={!ready || !position} onValueChange={value => void pick(value)}
      options={choices.map(name => ({ value: name, label: name, disabled: currentReference === name }))} />
  </div>
}
