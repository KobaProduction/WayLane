import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { CoreEditorSelect, coreEditorOptions } from '../shared/core-editor-select'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'
import { canEditNamedPolicyReferences, canUseNamedPolicyDraft, namedPolicyReferencePatch } from '../../model/blaze/named-policy-references'
import { OpenRuleSetBody } from './open-rule-set-body'
import { NamedPolicyReferences } from './named-policy-references'
import type { NamedPolicy, NativeRoutingGraph } from '../../model/blaze/runtime-snapshots'

type Action = 'policy_unlink' | 'policy_create_set' | 'policy_copy' | 'policy_link' | 'policy_set' | 'policy_remove'

export function NamedPolicies({ graph, editable, onStage, onDirty }: {
  graph: NativeRoutingGraph
  editable: boolean
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onDirty: (value: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [dialog, setDialog] = useState<{ operation: Action; revision: number; item?: NamedPolicy } | null>(null)
  const [name, setName] = useState('')
  const [listener, setListener] = useState('')
  const [target, setTarget] = useState('')
  const [refs, setRefs] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const list = graph.policies ?? []
  function open(operation: Action, item?: NamedPolicy) {
    if (!editable) return
    setDialog({ operation, item, revision: graph.revision })
    setName(item?.name ?? '')
    setTarget(item?.target ?? '')
    setListener('')
    setRefs(item?.references ?? [])
    onDirty(true)
  }
  function close() { setDialog(null); onDirty(false) }
  const action = dialog?.operation
  const needListener = action === 'policy_link' || action === 'policy_copy'
  const editRefs = canEditNamedPolicyReferences(dialog?.item)
  const usable = canUseNamedPolicyDraft(editable, dialog?.revision, graph.revision)
  const formDisabled = pending || !usable
  async function submit() {
    if (!dialog || formDisabled) return
    setPending(true)
    try {
      if (await onStage({ operation: dialog.operation, name: name.trim(),
        section: dialog.item?.section ?? (action === 'policy_copy' || action === 'policy_create_set' ? 'rule_sets' : 'routing'),
        ...(needListener && { listener }), ...(action === 'policy_set' && { target }),
        ...namedPolicyReferencePatch(usable, dialog.operation, dialog.item, refs),
      })) close()
    } finally { setPending(false) }
  }
  return <section className="space-y-2 border-t pt-4 text-sm">
    <div className="flex flex-wrap items-center gap-2"><h3 className="me-auto font-medium">{tr('policies')}</h3>
      {editable && <><Button size="sm" variant="outline" onClick={() => open('policy_create_set')}>{tr('policy_create_set')}</Button>
        <Button size="sm" variant="outline" onClick={() => open('policy_copy')}>{tr('policy_copy')}</Button>
        <Button size="sm" onClick={() => open('policy_set')}>{tr('policy_set')}</Button></>}
    </div>
    {graph.inbounds.filter(inbound => inbound.policy).map(inbound =>
      <Card key={'link-' + inbound.name} className="flex flex-wrap items-center gap-2 p-2">
        <span className="me-auto break-all">{inbound.name} → {inbound.policy}</span>
        {editable && <Button size="sm" variant="outline" onClick={() => open('policy_unlink', {
          name: inbound.name, section: 'routing', references: [], count: 0, target: null, used_by: [],
        })}>{tr('policy_unlink')}</Button>}
      </Card>)}
    {list.map(item => <Card key={item.name} role="group" aria-label={item.name} className="flex flex-wrap items-center gap-2 p-3">
      <div className="me-auto"><strong>{item.name}</strong> · {item.section} ({item.count})
        <p className="text-xs text-muted-foreground">{tr('usedBy')} {item.used_by.join(', ') || '—'}</p></div>
      {item.section === 'rule_sets' && <OpenRuleSetBody id={graph.id} name={item.name} />}
      {editable && <>{item.section === 'routing' && <>
        <Button size="sm" variant="ghost" onClick={() => open('policy_set', item)}>{t('edit')}</Button>
        <Button size="sm" variant="outline" onClick={() => open('policy_link', item)}>{tr('policy_link')}</Button>
      </>}
        <Button size="sm" variant="ghost" disabled={!!item.used_by.length || (item.section === 'rule_sets' && item.body_editable !== true)} onClick={() => open('policy_remove', item)}>{tr('policy_remove')}</Button></>}
    </Card>)}
    {dialog && <CoreEditorFormDialog isDialogOpen onOpenChange={v => { if (!v && !pending) close() }}
      title={tr(dialog.operation)} size="md" description={dialog.item?.name ?? tr('policies')}
      initialData={null} getCurrentData={() => ({ name, target, refs, listener })} inlinePersistValidation={false}
      footerExtra={<Button disabled={formDisabled || !name.trim() || (needListener && !listener) ||
        (!dialog.item && list.some(item => item.name === name.trim()))} onClick={() => void submit()}>{tr('draftStage')}</Button>}>
      {dialog.revision !== graph.revision && <p role="alert">{t('coreEditor.session.serverChanged')}</p>}
      <fieldset disabled={formDisabled} className="space-y-3 text-sm">
        <label className="block">{tr('outboundName')}<Input value={name} disabled={!!dialog.item} maxLength={128}
          onChange={event => setName(event.target.value)} /></label>
        {needListener && <CoreEditorSelect label={tr('nativeDnsListener')} value={listener} disabled={formDisabled}
          options={[{ value: '', label: '—' }, ...coreEditorOptions(graph.inbounds.map(item => item.name))]}
          onValueChange={setListener} />}
        {action === 'policy_unlink' && <p>{tr('policyUnlinkHint')}</p>}
        {action === 'policy_set' && <>
          <CoreEditorSelect label={tr('dnsDefault')} value={target} disabled={formDisabled} onValueChange={setTarget}
            options={[{ value: '', label: 'REJECT' }, { value: 'direct', label: 'DIRECT' },
              ...coreEditorOptions(graph.groups.map(group => group.name)),
              ...coreEditorOptions(graph.paths?.filter(path => path.section === 'chains').map(path => path.name) ?? [])]} />
          {editRefs && <NamedPolicyReferences references={refs}
            available={list.filter(v => v.section === 'rule_sets').map(v => v.name)}
            disabled={formDisabled} onChange={setRefs} />}
        </>}
      </fieldset>
    </CoreEditorFormDialog>}
  </section>
}
