import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { referenceChange, referenceChoices, type NamedRuleOwner } from '../../model/blaze/named-rule-body'
import type { BlazeRuleChange } from '../../lib/blaze-document-draft'

type Props = {
  owner: NamedRuleOwner; owners: NamedRuleOwner[]; ready: boolean
  stage: (change: BlazeRuleChange) => Promise<void>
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
  return <div className="flex flex-wrap items-end gap-2 text-xs">
    <label className="grid gap-1">{tr('ruleReferencePosition')}
      <select value={position} disabled={!ready} className="rounded border bg-background p-1"
        onChange={event => setDraft({ owner, position: event.target.value })}>
        <option value="" disabled>—</option>
        <option value={addPosition} disabled={owner.rules.length >= 64}>{tr('ruleReferenceAtEnd')}</option>
        {owner.rules.map(row => <optgroup key={row.index} label={String(row.index + 1)}>
          <option value={'insert:' + row.index} disabled={owner.rules.length >= 64}>{tr('ruleReferenceBefore')} {row.index + 1}</option>
          {row.kind === 'reference' && <option value={'replace:' + row.index}>{tr('ruleReferenceReplace')} {row.index + 1}</option>}
        </optgroup>)}
      </select>
    </label>
    <label className="grid gap-1">{tr('ruleReferenceStage')}
      <select value="" disabled={!ready || !position} className="rounded border bg-background p-1"
        onChange={event => void pick(event.target.value)}>
        <option value="">—</option>
        {choices.map(name => <option key={name} value={name} disabled={currentReference === name}>{name}</option>)}
      </select>
    </label>
  </div>
}
