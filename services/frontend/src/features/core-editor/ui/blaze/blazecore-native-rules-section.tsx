import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/shared/ui/button'
import { ruleSetBodyId } from '../../model/blaze/named-rule-body'
import { NamedRuleBodyReference } from './named-rule-body-reference'
import { ConditionBuilder } from './condition-builder'
import { condition, isGroup, matchLines, serializeCondition, type ConditionKind } from '../../lib/blaze-conditions'
import { Switch } from '@/shared/ui/switch'
import { Badge } from '@/shared/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeRuleChange } from '../../lib/blaze-document-draft'
import type { NativeGroup } from './routing-links'
import { $fetch } from '@/shared/api/http'

export type NativeRuleSummary = {
  index: number
  kind: ConditionKind | 'any_destination' | 'reference' | 'custom'
  reference?: string
  count: number
  action: 'allow' | 'block'
  destination: string | null
  removable: boolean
  no_resolve?: boolean
}
export type NativeRuleListener = {
  scope?: BlazeRuleChange['scope']
  name: string
  editable: boolean
  rule_count: number
  rules: NativeRuleSummary[]
}
export type NativeRulesSnapshot = { revision: number; listeners: NativeRuleListener[] }


type NativeRulesProps = {
  configId: string
  revision: number
  canEdit: boolean
  saving: boolean
  groups: NativeGroup[]
  draftSnapshot: NativeRulesSnapshot | null
  onStageRule: (change: BlazeRuleChange) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
}
type Translate = (key: string, values?: Record<string, number | string>) => string
type StageRule = (change: BlazeRuleChange) => Promise<void>
type RemoveRule = { listener: NativeRuleListener; rule: NativeRuleSummary }

function useNativeRuleSnapshot(configId: string, revision: number) {
  const [saved, setSaved] = useState<NativeRulesSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const request = useRef(0)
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
  return { saved, loading, error, refresh }
}

type RuleDisplay = {
  tr: Translate; ready: boolean; openRule: (listener: NativeRuleListener, rule?: NativeRuleSummary) => void;
  openFallback: (listener: NativeRuleListener, rule: NativeRuleSummary) => void;
  stage: StageRule; setRemoving: (value: RemoveRule) => void;
}

function NativeRuleRow({ listener, rule, tr, ready, openRule, openFallback, stage, setRemoving }: RuleDisplay & {
  listener: NativeRuleListener; rule: NativeRuleSummary;
}) {
  return <div
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
              <span className="break-words">
                {rule.index + 1}. {tr(`nativeRuleKind_${rule.kind}`)} · {rule.reference ?? tr(rule.action === 'allow' ? 'nativeRuleAllow' : 'nativeRuleBlock')}
                {rule.kind !== 'any_destination' && !rule.reference ? ` · ${tr('nativeRuleMatchCount', { count: rule.count })}` : ''}
                {rule.destination ? ` → ${rule.destination}` : ''}
              </span>
              {!rule.removable && rule.kind === 'any_destination' &&
                <Button type="button" variant="outline" size="sm" disabled={!ready}
                  onClick={() => openFallback(listener, rule)}>{tr('nativeRuleFallback')}</Button>}
              {rule.removable && <div className="flex flex-wrap items-center gap-1">
                <Button type="button" variant="ghost" size="sm" disabled={!ready || rule.kind === 'reference' || rule.kind === 'custom'}
                  onClick={() => openRule(listener, rule)}>
                  <Pencil className="me-1 size-3.5" aria-hidden />{tr('nativeRuleEdit')}
                </Button>
                <Button type="button" variant="outline" size="icon" className="size-8"
                  aria-label={tr('nativeRuleMoveUp')} disabled={!ready || rule.index === 0}
                  onClick={() => { void stage({ operation: 'native_rule_move',
                    name: listener.name, scope: listener.scope, index: rule.index, to_index: rule.index - 1 }) }}>
                  <ArrowUp className="size-3.5" aria-hidden />
                </Button>
                <Button type="button" variant="outline" size="icon" className="size-8"
                  aria-label={tr('nativeRuleMoveDown')}
                  disabled={!ready || rule.index >= listener.rules.length - (listener.scope ? 1 : 2)}
                  onClick={() => { void stage({ operation: 'native_rule_move',
                    name: listener.name, scope: listener.scope, index: rule.index, to_index: rule.index + 1 }) }}>
                  <ArrowDown className="size-3.5" aria-hidden />
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={!ready}
                  onClick={() => setRemoving({ listener, rule })}>
                  <Trash2 className="me-1 size-3.5" aria-hidden />{tr('nativeRuleRemove')}
                </Button>
              </div>}
            </div>
}

function NativeRuleCards({ configId, snapshot, tr, ready, openRule, openFallback, stage, setRemoving }: RuleDisplay & { configId: string; snapshot: NativeRulesSnapshot }) {
  return <>
      {snapshot.listeners.length === 0 && <p className="text-sm text-muted-foreground">{tr('nativeRulesEmpty')}</p>}
      <div className="grid gap-3">
        {snapshot.listeners.map(listener => <div key={(listener.scope ?? 'inbounds') + '/' + listener.name} id={listener.scope === 'rule_sets' ? ruleSetBodyId(configId, listener.name) : undefined}
          tabIndex={-1} aria-label={listener.name} role="region" className="min-w-0 space-y-3 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              {listener.scope && <Badge variant="secondary">{tr(listener.scope === 'routing' ? 'policyScope' : 'setScope')}</Badge>}
              <strong className="break-all font-medium">{listener.name}</strong>
              <Badge variant="outline">{tr('nativeRuleCount', { count: listener.rule_count })}</Badge>
            </div>
            {listener.editable ? <Button type="button" variant="outline" size="sm"
              disabled={!ready} onClick={() => openRule(listener)}>{tr('nativeRuleAdd')}</Button> :
              <Badge variant="secondary"><ShieldAlert className="me-1 size-3" aria-hidden />{tr('nativeRulesCustom')}</Badge>}
          </div>
          <NamedRuleBodyReference owner={listener} owners={snapshot.listeners} ready={ready} stage={stage} />
          {listener.editable && <div className="space-y-2">
            {listener.rules.map(rule => <NativeRuleRow key={rule.index} listener={listener} rule={rule} tr={tr} ready={ready}
              openRule={openRule} openFallback={openFallback} stage={stage} setRemoving={setRemoving} />)}
          </div>}
          {!listener.editable && <p className="text-xs text-muted-foreground">{tr('nativeRulesReadOnly')}</p>}
        </div>)}
      </div>

  </>
}

function NativeRuleForm(props: {
  editing: NativeRuleListener; editingRule: NativeRuleSummary | null; tr: Translate; pending: boolean; ready: boolean; valid: boolean;
  tree: ReturnType<typeof condition>; replaceMatch: boolean; action: 'allow' | 'block'; destination: string; noResolve: boolean;
  validMatches: boolean; groups: NativeGroup[]; close: () => void; submitRule: () => void;
  setTree: (value: ReturnType<typeof condition>) => void; setReplaceMatch: (value: boolean) => void;
  setAction: (value: 'allow' | 'block') => void; setDestination: (value: string) => void; setNoResolve: (value: boolean) => void;
}) {
  const { editing, editingRule, tr, pending, ready, valid, tree, replaceMatch, action, destination, noResolve, validMatches,
    groups, close, submitRule, setTree, setReplaceMatch, setAction, setDestination, setNoResolve } = props
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open && !pending) { close() } }}
      title={tr('nativeRuleEditTitle', { name: editing.name })}
      description={tr(editingRule ? 'nativeRuleRetargetHint' : 'nativeRuleWriteOnly')}
      showDescription size="md" inlinePersistValidation={false}
      initialData={{ tree: null,
        action: editingRule?.action ?? 'block',
        destination: editingRule?.destination && editingRule.destination !== 'DIRECT'
          ? `group:${editingRule.destination}` : 'direct',
        noResolve: editingRule?.no_resolve ?? false }}
      getCurrentData={() => ({ tree: replaceMatch ? tree : null, action, destination, noResolve })}
      footerExtra={<Button type="button" size="sm" disabled={!ready || !valid}
        onClick={submitRule}>
        {pending ? tr('groupSaving') : tr('draftStage')}
      </Button>}>
      <div className="space-y-3">
        {editingRule && <label className="flex items-center gap-2 text-sm">
          <Switch checked={replaceMatch} disabled={pending} onCheckedChange={setReplaceMatch} />
          {tr('conditionReplace')}
        </label>}
        {(!editingRule || replaceMatch) && <fieldset className="min-w-0 space-y-2" disabled={pending}>
          <legend className="text-sm">{tr('nativeRuleCondition')}</legend>
          <ConditionBuilder node={tree} change={next => { setReplaceMatch(true); setTree(next) }} />
          {replaceMatch && !validMatches && <p role="status" className="text-xs text-muted-foreground">{tr('conditionIncomplete')}</p>}
        </fieldset>}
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
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={noResolve} disabled={pending} onCheckedChange={setNoResolve}
            aria-label={tr('nativeRuleNoResolve')} />
          {tr('nativeRuleNoResolve')}
        </label>
        <p className="text-xs text-muted-foreground">{tr('nativeRuleOrderHint')}</p>
      </div>
    </CoreEditorFormDialog>
}

function NativeFallbackForm({ fallbackEditing, pending, tr, ready, fallbackBaseline, fallbackTarget, fallbackDirty, groups, close, stage, setFallbackTarget }: {
  fallbackEditing: NativeRuleListener; pending: boolean; tr: Translate; ready: boolean; fallbackBaseline: string;
  fallbackTarget: string; fallbackDirty: boolean; groups: NativeGroup[]; close: () => void; stage: StageRule; setFallbackTarget: (value: string) => void;
}) {
  return <CoreEditorFormDialog isDialogOpen
      onOpenChange={open => { if (!open && !pending) close() }}
      title={tr('nativeRuleFallback')}
      description={tr('nativeRuleFallbackHint')} showDescription size="md"
      inlinePersistValidation={false}
      initialData={fallbackBaseline} getCurrentData={() => fallbackTarget}
      footerExtra={<Button type="button" size="sm"
        disabled={!ready || !fallbackDirty} onClick={() => { if (fallbackDirty) void stage({
          operation: 'native_rule_fallback', name: fallbackEditing.name,
          destination: fallbackTarget === 'reject' ? null : fallbackTarget === 'direct' ? 'DIRECT' : fallbackTarget.slice(6),
        }) }}>{tr('draftStage')}</Button>}>
      <label className="block space-y-2 text-sm"><span>{tr('routeDestination')}</span>
        <Select value={fallbackTarget} disabled={!ready} onValueChange={setFallbackTarget}>
          <SelectTrigger aria-label={tr('routeDestination')}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="reject">{tr('nativeRuleBlock')}</SelectItem>
            <SelectItem value="direct">DIRECT</SelectItem>
            {groups.map(group => <SelectItem key={group.name} value={`group:${group.name}`}>{group.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </label>
    </CoreEditorFormDialog>
}

function NativeRuleRemove({ removing, pending, ready, tr, cancelLabel, stage, setRemoving }: {
  removing: RemoveRule | null; pending: boolean; ready: boolean; tr: Translate; cancelLabel: string; stage: StageRule;
  setRemoving: (value: RemoveRule | null) => void;
}) {
  return <AlertDialog open={removing !== null} onOpenChange={open => { if (!open && !pending) setRemoving(null) }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{tr('nativeRuleRemove')}</AlertDialogTitle>
        <AlertDialogDescription>{tr('nativeRuleRemoveConfirm')}</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
        <AlertDialogAction disabled={!ready || !removing} onClick={event => {
          event.preventDefault()
          if (removing) void stage({ operation: 'native_rule_remove', name: removing.listener.name, scope: removing.listener.scope, index: removing.rule.index })
        }}>{tr('nativeRuleRemove')}</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
}

function createRuleChange(editing: NativeRuleListener, editingRule: NativeRuleSummary | null, kind: ConditionKind, values: string[],
  action: 'allow' | 'block', destination: string | null, noResolve: boolean): BlazeRuleChange {
  const owner = { name: editing.name, scope: editing.scope }
  if (!editingRule) return {
    ...owner, operation: 'native_rule_add', kind, values, action, destination, ...(noResolve ? { no_resolve: true } : {}),
  }
  const assignment = {
    ...owner, index: editingRule.index, action, destination,
    ...(noResolve !== (editingRule.no_resolve ?? false) ? { no_resolve: noResolve } : {}),
  }
  if (values.length) return { ...assignment, operation: 'native_rule_replace', kind, values }
  return { ...assignment, operation: 'native_rule_retarget' }
}

function ruleMatches(tree: ReturnType<typeof condition>, replace: boolean, existing: NativeRuleSummary | null) {
  if (!replace && existing) return []
  const value = serializeCondition(tree)
  if (!value) return []
  return isGroup(tree.kind) ? [JSON.stringify(value)] : matchLines(tree.text)
}

function destinationChoice(value: string | null | undefined, fallback = 'direct') {
  if (!value) return fallback
  return value === 'DIRECT' ? 'direct' : 'group:' + value
}

function requestTarget(action: 'allow' | 'block', destination: string) {
  if (action === 'block') return null
  return destination === 'direct' ? 'DIRECT' : destination.slice(6)
}

type RuleDraftStatusInput = {
  editing: NativeRuleListener | null; editingRule: NativeRuleSummary | null; kind: ConditionKind;
  action: 'allow' | 'block'; destination: string; noResolve: boolean; replaceMatch: boolean;
}

function ruleDraftStatus(state: RuleDraftStatusInput) {
  const { editing, editingRule, kind, action, destination, noResolve, replaceMatch } = state
  const originalDestination = destinationChoice(editingRule?.destination)
  const actionChanged = editingRule !== null && (action !== editingRule.action ||
    destination !== originalDestination || noResolve !== (editingRule.no_resolve ?? false))
  const dirty = editing !== null && (replaceMatch ||
    (editingRule ? kind !== editingRule.kind || actionChanged : kind !== 'ip_cidr' || action !== 'block' || noResolve))
  return { dirty, actionChanged }
}

function ruleMatchesValid(matches: string[], kind: ConditionKind) {
  return matches.length > 0 && matches.length <= 16 && new Set(matches).size === matches.length &&
    matches.every(item => item.length <= (isGroup(kind) ? 4096 : 128))
}

function ruleStageValid({ action, destination, groups, editingRule, validMatches, dirty, replaceMatch, actionChanged }: {
  action: 'allow' | 'block'; destination: string; groups: NativeGroup[]; editingRule: NativeRuleSummary | null;
  validMatches: boolean; dirty: boolean; replaceMatch: boolean; actionChanged: boolean;
}) {
  const validTarget = action === 'block' || destination === 'direct' ||
    groups.some(group => 'group:' + group.name === destination)
  return validTarget && (editingRule ? (validMatches && dirty) || (!replaceMatch && actionChanged) : validMatches)
}

/** Typed BlazeCore routes edit rule placement, never read original CIDR/domain lists. */
export function BlazeCoreNativeRulesSection({ configId, revision, canEdit, saving, groups,
  draftSnapshot, onStageRule, onDirtyChange }: NativeRulesProps) {
  const { t } = useTranslation()
  const tr = (key: string, values?: Record<string, number | string>) => t(`coreEditor.blaze.${key}`, values)
  const { saved, loading, error, refresh } = useNativeRuleSnapshot(configId, revision)
  const snapshot = draftSnapshot ?? saved
  const [pending, setPending] = useState(false)
  const [editing, setEditing] = useState<NativeRuleListener | null>(null)
  const [editingRule, setEditingRule] = useState<NativeRuleSummary | null>(null)
  const [fallbackEditing, setFallbackEditing] = useState<NativeRuleListener | null>(null)
  const [fallbackTarget, setFallbackTarget] = useState('direct')
  const [removing, setRemoving] = useState<{ listener: NativeRuleListener; rule: NativeRuleSummary } | null>(null)
  const [tree, setTree] = useState(() => condition('ip_cidr'))
  const [replaceMatch, setReplaceMatch] = useState(false)
  const kind = tree.kind
  const [action, setAction] = useState<'allow' | 'block'>('block')
  const [destination, setDestination] = useState('direct')
  const [noResolve, setNoResolve] = useState(false)
  const activeOwner = editing ?? fallbackEditing ?? removing?.listener
  const staleOwner = !!activeOwner && !snapshot?.listeners.includes(activeOwner)
  const ready = canEdit && !saving && !pending && !staleOwner && !!snapshot && snapshot.revision === revision && !loading && !error

  const { dirty, actionChanged } = ruleDraftStatus({ editing, editingRule, kind, action, destination, noResolve, replaceMatch })
  const previousFallback = fallbackEditing?.rules[fallbackEditing.rules.length - 1]?.destination
  const fallbackBaseline = destinationChoice(previousFallback, 'reject')
  const fallbackDirty = fallbackEditing !== null && fallbackTarget !== fallbackBaseline
  useEffect(() => { onDirtyChange(dirty || fallbackDirty); return () => onDirtyChange(false) },
    [dirty, fallbackDirty, onDirtyChange])


  const matches = useMemo(() => ruleMatches(tree, replaceMatch, editingRule), [tree, replaceMatch, editingRule])
  const validMatches = ruleMatchesValid(matches, kind)
  const valid = ruleStageValid({ action, destination, groups, editingRule, validMatches, dirty, replaceMatch, actionChanged })

  function openRule(item: NativeRuleListener, rule: NativeRuleSummary | null = null) {
    if (!ready || !item.editable || (rule && !rule.removable)) return
    setEditing(item)
    setEditingRule(rule)
    setTree(condition(rule && rule.kind !== 'any_destination' && rule.kind !== 'custom' && rule.kind !== 'reference'
      ? rule.kind : 'ip_cidr'))
    setAction(rule?.action ?? 'block')
    setDestination(rule?.destination && rule.destination !== 'DIRECT'
      ? `group:${rule.destination}` : 'direct')
    setNoResolve(rule?.no_resolve ?? false)
    setReplaceMatch(false)
  }

  function submitRule() {
    if (!editing || !valid) return
    void stage(createRuleChange(editing, editingRule, kind, matches, action, requestTarget(action, destination), noResolve))
  }
  function openFallback(item: NativeRuleListener, rule: NativeRuleSummary) {
    if (!ready || !item.editable || rule.removable) return
    setFallbackEditing(item)
    setFallbackTarget(!rule.destination ? 'reject' : rule.destination === 'DIRECT' ? 'direct' : `group:${rule.destination}`)
  }

  async function stage(change: BlazeRuleChange) {
    if (!ready) return
    setPending(true)
    try {
      if (await onStageRule(change)) {
        toast.success(tr('draftStaged'))
        setEditing(null)
        setEditingRule(null)
        setFallbackEditing(null)
        setRemoving(null)
        setReplaceMatch(false)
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
    {staleOwner && <p role="alert">{t('coreEditor.session.serverChanged')}</p>}
    {snapshot && !loading && <NativeRuleCards configId={configId} snapshot={snapshot} tr={tr} ready={ready}
      openRule={openRule} openFallback={openFallback} stage={stage} setRemoving={setRemoving} />}
    {editing && <NativeRuleForm editing={editing} editingRule={editingRule} tr={tr} pending={pending} ready={ready} valid={valid}
      tree={tree} replaceMatch={replaceMatch} action={action} destination={destination} noResolve={noResolve} validMatches={validMatches}
      groups={groups} close={() => { setEditing(null); setReplaceMatch(false) }} submitRule={submitRule}
      setTree={setTree} setReplaceMatch={setReplaceMatch} setAction={setAction} setDestination={setDestination} setNoResolve={setNoResolve} />}
    {fallbackEditing && <NativeFallbackForm fallbackEditing={fallbackEditing} pending={pending} tr={tr} ready={ready}
      fallbackBaseline={fallbackBaseline} fallbackTarget={fallbackTarget} fallbackDirty={fallbackDirty} groups={groups}
      close={() => setFallbackEditing(null)} stage={stage} setFallbackTarget={setFallbackTarget} />}
    <NativeRuleRemove removing={removing} pending={pending} ready={ready} tr={tr} cancelLabel={t('cancel')} stage={stage} setRemoving={setRemoving} />
  </section>
}
