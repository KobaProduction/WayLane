import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, ShieldAlert, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { CoreEditorFormDialog } from '@/features/core-editor/components/shared/core-editor-form-dialog'
import type { BlazeRuleChange } from '@/features/core-editor/kit/blaze-document-draft'
import type { NativeGroup } from './routing-links'
import { $fetch } from '@/service/http'

export type NativeRuleSummary = {
  index: number
  kind: 'ip_cidr' | 'domain_keyword' | 'any_destination'
  count: number
  action: 'allow' | 'block'
  destination: string | null
  removable: boolean
}
export type NativeRuleListener = {
  name: string
  editable: boolean
  rule_count: number
  rules: NativeRuleSummary[]
}
export type NativeRulesSnapshot = { revision: number; listeners: NativeRuleListener[] }

/** Typed BlazeCore routes edit rule placement, never read original CIDR/domain lists. */
export function BlazeCoreNativeRulesSection({ configId, revision, canEdit, saving, groups,
  draftSnapshot, onStageRule, onDirtyChange }: {
  configId: string
  revision: number
  canEdit: boolean
  saving: boolean
  groups: NativeGroup[]
  draftSnapshot: NativeRulesSnapshot | null
  onStageRule: (change: BlazeRuleChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const [saved, setSaved] = useState<NativeRulesSnapshot | null>(null)
  const snapshot = draftSnapshot ?? saved
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const [editing, setEditing] = useState<NativeRuleListener | null>(null)
  const [removing, setRemoving] = useState<{ listener: string; rule: NativeRuleSummary } | null>(null)
  const [kind, setKind] = useState<'ip_cidr' | 'domain_keyword'>('ip_cidr')
  const [matchInput, setMatchInput] = useState('')
  const [action, setAction] = useState<'allow' | 'block'>('block')
  const [destination, setDestination] = useState('direct')
  const request = useRef(0)
  const ready = canEdit && !saving && !pending && !!snapshot && snapshot.revision === revision && !loading && !error

  const dirty = editing !== null && (matchInput.length > 0 || kind !== 'ip_cidr' || action !== 'block')
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])

  const refresh = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError(false)
    try {
      const result = await $fetch<NativeRulesSnapshot>(`/api/core-configurations/blazecore/${configId}/rules`, { retry: 0 })
      if (current === request.current) setSaved(result)
    } catch { if (current === request.current) { setSaved(null); setError(true) } }
    finally { if (current === request.current) setLoading(false) }
  }, [configId])
  useEffect(() => { void refresh(); return () => { request.current += 1 } }, [refresh, revision])
  const matches = useMemo(() => matchInput.split(/\r?\n/).map(s => s.trim()).filter(Boolean), [matchInput])
  const valid = matches.length > 0 && matches.length <= 16 && new Set(matches).size === matches.length &&
    matches.every(item => item.length <= 128) &&
    (action === 'block' || destination === 'direct' ||
      groups.some(group => `group:${group.name}` === destination))

  function openRule(item: NativeRuleListener) {
    if (!ready || !item.editable) return
    setEditing(item)
    setKind('ip_cidr')
    setAction('block')
    setDestination('direct')
    setMatchInput('')
  }
  async function stage(change: BlazeRuleChange) {
    if (!ready) return
    setPending(true)
    try {
      if (await onStageRule(change)) {
        toast.success(tr('draftStaged'))
        setEditing(null)
        setRemoving(null)
        setMatchInput('')
      }
    } finally { setPending(false) }
  }

  return <section className="space-y-3 border-t pt-4" aria-label={tr('nativeRulesTitle')}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-sm font-semibold">{tr('nativeRulesTitle')}</h3>
        <p className="max-w-3xl text-xs text-muted-foreground">{tr('nativeRulesDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading || pending}
        onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tr('routeReload')}
      </Button>
    </div>
    {loading && !draftSnapshot && <p role="status" className="text-sm text-muted-foreground">{tr('routeLoading')}</p>}
    {error && !draftSnapshot && <p role="alert" className="text-sm text-destructive">{tr('routeLoadError')}</p>}
    {snapshot && !loading && <>
      {snapshot.listeners.length === 0 && <p className="text-sm text-muted-foreground">{tr('nativeRulesEmpty')}</p>}
      <div className="grid gap-3">
        {snapshot.listeners.map(listener => <div key={listener.name} className="min-w-0 space-y-3 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <strong className="break-all font-medium">{listener.name}</strong>
              <Badge variant="outline">{tr('nativeRuleCount', { count: listener.rule_count })}</Badge>
            </div>
            {listener.editable ? <Button type="button" variant="outline" size="sm"
              disabled={!ready} onClick={() => openRule(listener)}>{tr('nativeRuleAdd')}</Button> :
              <Badge variant="secondary"><ShieldAlert className="me-1 size-3" aria-hidden />{tr('nativeRulesCustom')}</Badge>}
          </div>
          {listener.editable && <div className="space-y-2">
            {listener.rules.map(rule => <div key={rule.index}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
              <span className="break-words">
                {rule.index + 1}. {tr(`nativeRuleKind_${rule.kind}`)} · {rule.action.toUpperCase()}
                {rule.kind !== 'any_destination' ? ` · ${tr('nativeRuleMatchCount', { count: rule.count })}` : ''}
                {rule.destination ? ` → ${rule.destination}` : ''}
              </span>
              {rule.removable && <Button type="button" variant="ghost" size="sm"
                disabled={!ready} onClick={() => setRemoving({ listener: listener.name, rule })}>
                <Trash2 className="me-1 size-3.5" aria-hidden />{tr('nativeRuleRemove')}
              </Button>}
            </div>)}
          </div>}
          {!listener.editable && <p className="text-xs text-muted-foreground">{tr('nativeRulesReadOnly')}</p>}
        </div>)}
      </div>
    </>}
    {editing && <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) { setEditing(null); setMatchInput('') } }}
      title={tr('nativeRuleEditTitle', { name: editing.name })}
      description={tr('nativeRuleWriteOnly')} showDescription size="md" inlinePersistValidation={false}
      initialData={{ kind: 'ip_cidr', matchInput: '', action: 'block', destination: 'direct' }}
      getCurrentData={() => ({ kind, matchInput, action, destination })}
      footerExtra={<Button type="button" size="sm" disabled={!ready || !valid}
        onClick={() => { if (editing && valid) void stage({ operation: 'native_rule_add', name: editing.name,
          kind, values: matches, action,
          destination: action === 'block' ? null : destination === 'direct' ? 'DIRECT' : destination.slice(6) }) }}>
        {pending ? tr('groupSaving') : tr('draftStage')}
      </Button>}>
      <div className="space-y-3">
        <label className="block space-y-1.5 text-sm"><span>{tr('nativeRuleCondition')}</span>
          <Select value={kind} disabled={pending} onValueChange={value => setKind(value as 'ip_cidr' | 'domain_keyword')}>
            <SelectTrigger aria-label={tr('nativeRuleCondition')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ip_cidr">{tr('nativeRuleKind_ip_cidr')}</SelectItem>
              <SelectItem value="domain_keyword">{tr('nativeRuleKind_domain_keyword')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="block space-y-1.5 text-sm"><span>{tr('nativeRuleMatches')}</span>
          <Textarea className="min-h-28 font-mono"
            rows={4} dir="ltr" aria-label={tr('nativeRuleMatches')}
            placeholder={kind === 'ip_cidr' ? '10.77.0.0/24' : 'example.org'} value={matchInput}
            disabled={pending} onChange={event => setMatchInput(event.target.value)} />
        </label>
        <label className="block space-y-1.5 text-sm"><span>{tr('nativeRuleAction')}</span>
          <Select value={action} disabled={pending} onValueChange={value => setAction(value as 'allow' | 'block')}>
            <SelectTrigger aria-label={tr('nativeRuleAction')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="block">{tr('nativeRuleBlock')}</SelectItem>
              <SelectItem value="allow">{tr('nativeRuleAllow')}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        {action === 'allow' && <label className="block space-y-1.5 text-sm"><span>{tr('routeDestination')}</span>
          <Select value={destination} disabled={pending} onValueChange={setDestination}>
            <SelectTrigger aria-label={tr('routeDestination')}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="direct">DIRECT</SelectItem>
              {groups.map(group => <SelectItem key={group.name} value={`group:${group.name}`}>{group.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>}
        <p className="text-xs text-muted-foreground">{tr('nativeRuleOrderHint')}</p>
      </div>
    </CoreEditorFormDialog>}
    <AlertDialog open={removing !== null} onOpenChange={open => { if (!open && !pending) setRemoving(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('nativeRuleRemove')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('nativeRuleRemoveConfirm')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={!ready || !removing} onClick={event => {
          event.preventDefault()
          if (removing) void stage({ operation: 'native_rule_remove', name: removing.listener, index: removing.rule.index })
        }}>{tr('nativeRuleRemove')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </section>
}
