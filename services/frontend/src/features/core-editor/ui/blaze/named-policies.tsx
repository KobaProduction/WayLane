import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeEntryChange } from '../../lib/blaze-document-draft'
import type { NamedPolicy, NativeRoutingGraph } from './routing-links'

type Action = 'policy_unlink' | 'policy_create_set' | 'policy_copy' | 'policy_link' | 'policy_set' | 'policy_remove'
const selectClass = 'block w-full rounded-md border bg-background p-2'

export function NamedPolicies({ graph, editable, onStage, onDirty }: {
  graph: NativeRoutingGraph
  editable: boolean
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onDirty: (value: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [dialog, setDialog] = useState<{ operation: Action; item?: NamedPolicy } | null>(null)
  const [name, setName] = useState('')
  const [listener, setListener] = useState('')
  const [target, setTarget] = useState('')
  const [refs, setRefs] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const list = graph.policies ?? []
  function open(operation: Action, item?: NamedPolicy) {
    setDialog({ operation, item })
    setName(item?.name ?? '')
    setTarget(item?.target ?? '')
    setListener('')
    setRefs(item?.references ?? [])
    onDirty(true)
  }
  function close() { setDialog(null); onDirty(false) }
  const action = dialog?.operation
  const needListener = action === 'policy_link' || action === 'policy_copy'
  const editRefs = !dialog?.item || dialog.item.references.length === dialog.item.count
  async function submit() {
    if (!dialog || pending) return
    setPending(true)
    try {
      if (await onStage({ operation: dialog.operation, name: name.trim(),
        section: dialog.item?.section ?? (action === 'policy_copy' || action === 'policy_create_set' ? 'rule_sets' : 'routing'),
        ...(needListener && { listener }), ...(action === 'policy_set' && { target, ...(editRefs && { references: refs }) }),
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
      <div key={'link-' + inbound.name} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
        <span className="me-auto break-all">{inbound.name} → {inbound.policy}</span>
        {editable && <Button size="sm" variant="outline" onClick={() => open('policy_unlink', {
          name: inbound.name, section: 'routing', references: [], count: 0, target: null, used_by: [],
        })}>{tr('policy_unlink')}</Button>}
      </div>)}
    {list.map(item => <div key={item.name} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
      <div className="me-auto"><strong>{item.name}</strong> · {item.section} ({item.count})
        <p className="text-xs text-muted-foreground">{tr('usedBy')} {item.used_by.join(', ') || '—'}</p></div>
      {editable && <>{item.section === 'routing' && <>
        <Button size="sm" variant="ghost" onClick={() => open('policy_set', item)}>{t('edit')}</Button>
        <Button size="sm" variant="outline" onClick={() => open('policy_link', item)}>{tr('policy_link')}</Button>
      </>}
        <Button size="sm" variant="ghost" disabled={!!item.used_by.length} onClick={() => open('policy_remove', item)}>{tr('policy_remove')}</Button></>}
    </div>)}
    {dialog && <CoreEditorFormDialog isDialogOpen onOpenChange={v => { if (!v && !pending) close() }}
      title={tr(dialog.operation)} size="md" description={dialog.item?.name ?? tr('policies')}
      initialData={null} getCurrentData={() => ({ name, target, refs, listener })} inlinePersistValidation={false}
      footerExtra={<Button disabled={pending || !name.trim() || (needListener && !listener) ||
        (!dialog.item && list.some(item => item.name === name.trim()))} onClick={() => void submit()}>{tr('draftStage')}</Button>}>
      <fieldset disabled={pending} className="space-y-3 text-sm">
        <label className="block">{tr('outboundName')}<Input value={name} disabled={!!dialog.item} maxLength={128}
          onChange={event => setName(event.target.value)} /></label>
        {needListener && <label className="block">{tr('nativeDnsListener')}
          <select className={selectClass} value={listener} onChange={e => setListener(e.target.value)}>
            <option value="">—</option>{graph.inbounds.map(item => <option key={item.name}>{item.name}</option>)}
          </select></label>}
        {action === 'policy_unlink' && <p>{tr('policyUnlinkHint')}</p>}
        {action === 'policy_set' && <>
          <label className="block">{tr('dnsDefault')}
            <select className={selectClass} value={target} onChange={e => setTarget(e.target.value)}>
              <option value="">REJECT</option><option value="direct">DIRECT</option>
              {graph.groups.map(group => <option key={group.name}>{group.name}</option>)}
              {graph.paths?.filter(path => path.section === 'chains').map(path => <option key={path.name}>{path.name}</option>)}
            </select></label>
          {editRefs && <><div className="flex flex-wrap gap-2">
            {list.filter(v => v.section === 'rule_sets' && !refs.includes(v.name)).map(v =>
              <Button key={v.name} size="sm" variant="outline" onClick={() => setRefs([...refs, v.name])}>+ {v.name}</Button>)}
          </div>{refs.map((ref, i) => <Button key={i} size="sm" variant="secondary"
            onClick={() => setRefs(refs.filter((_, n) => n !== i))}>{i + 1}. {ref} ×</Button>)}</>}
        </>}
      </fieldset>
    </CoreEditorFormDialog>}
  </section>
}
