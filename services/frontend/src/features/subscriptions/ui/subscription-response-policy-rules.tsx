import { ResponseRuleHeadersEditor } from './response-rule-headers-editor'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { SubscriptionTablePagination } from './subscription-table-pagination'
import { POLICY_REASONS, reasonLabel, type PolicyMode, type PolicyMatch, type PolicyReason, type ResponseRule } from '../model/response-policy-contract'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { MoreHorizontal, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

type Props = {
  rules: ResponseRule[]
  canEdit: boolean
  onAdd: (rule: ResponseRule) => void
  onUpdate: (index: number, rule: ResponseRule) => void
  onRemove: (index: number) => void
  onMove: (from: number, to: number) => void
  onEditMessages: (reason: PolicyReason) => void
}

type RuleRow = { rule: ResponseRule; index: number }
type Translate = ReturnType<typeof useTranslation>['t']
type RuleLabels = { t: Translate; tc: (key: string, options?: Record<string, unknown>) => string }
type SetDraftField = <K extends keyof ResponseRule>(key: K, value: ResponseRule[K]) => void
type RuleTableActions = {
  setDetailRow: (row: RuleRow | null) => void
  openEdit: (index: number) => void
  setDeleteIndex: (index: number | null) => void
}

type PolicyRuleRowProps = RuleRow & RuleLabels & RuleTableActions & Pick<Props, 'rules' | 'canEdit' | 'onMove'>
function PolicyRuleRow({ rule, index, rules, canEdit, onMove, openEdit, setDeleteIndex, setDetailRow, t, tc }: PolicyRuleRowProps) {
  return (
  <TableRow className="cursor-pointer" onClick={() => setDetailRow({ rule, index })}>
    <TableCell className="tabular-nums text-muted-foreground">{index + 1}</TableCell>
    <TableCell className="font-medium"><Button type="button" variant="link" className="h-auto p-0 text-left font-medium" onClick={event => { event.stopPropagation(); setDetailRow({ rule, index }) }}>{rule.name}</Button></TableCell>
    <TableCell>
      <div className="min-w-0">
        <Badge variant="outline">{tc(rule.ua_match)}</Badge>
        <p className="mt-1 max-w-[16rem] truncate font-mono text-xs text-muted-foreground" dir="ltr">{rule.ua_value || '—'}</p>
      </div>
    </TableCell>
    <TableCell><span className="text-sm">{tc(`reason.${rule.reason}`, { defaultValue: reasonLabel(rule.reason) })}</span></TableCell>
    <TableCell>
      <Badge variant={rule.mode === 'notice_200' ? 'secondary' : 'outline'}>
        {rule.mode === 'notice_200' || /^happ(?:$|\/)/i.test(rule.ua_value) ? tc('notice200') : tc('httpError')}
      </Badge>
    </TableCell>
    <TableCell>
      <Badge variant={rule.active === false ? 'outline' : 'secondary'}>
        {rule.active === false ? t('subscriptionAccess.ui.webhooks.statusDisabled') : t('subscriptionAccess.ui.webhooks.statusEnabled')}
      </Badge>
    </TableCell>
    <TableCell className="text-right" onClick={event => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}><MoreHorizontal className="size-4" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setDetailRow({ rule, index })}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
          {canEdit && <DropdownMenuItem onSelect={() => openEdit(index)}>{t('edit')}</DropdownMenuItem>}
          {canEdit && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(index, index - 1)}>{tc('moveUp')}</DropdownMenuItem>
            <DropdownMenuItem disabled={index === rules.length - 1} onSelect={() => onMove(index, index + 1)}>{tc('moveDown')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteIndex(index)}>{t('delete')}</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </TableCell>
  </TableRow>
  )
}

type PolicyRulesTableProps = RuleLabels & RuleTableActions & Pick<Props, 'rules' | 'canEdit' | 'onMove'> & {
  visibleRows: RuleRow[]
  currentPage: number
  pageSize: number
  rowCount: number
  openCreate: () => void
  setPageIndex: (index: number) => void
  setPageSize: (size: number) => void
}
function PolicyRulesTable(props: PolicyRulesTableProps) {
  const { visibleRows, currentPage, pageSize, rowCount, openCreate, setPageIndex, setPageSize, ...actions } = props
  const { rules, canEdit, onMove, openEdit, setDeleteIndex, setDetailRow, t, tc } = actions
  return (
    <div className="overflow-hidden rounded-md border">
      {visibleRows.length > 0 ? (
        <Table className="min-w-[900px]">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[64px]">{t('subscriptionAccess.ui.rules.priority')}</TableHead>
            <TableHead>{tc('name')}</TableHead>
            <TableHead>{tc('uaLabel')}</TableHead>
            <TableHead>{tc('reasonLabel')}</TableHead>
            <TableHead>{tc('responseLabel')}</TableHead>
            <TableHead className="w-[90px]">{tc('ruleActive')}</TableHead>
            <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map(({ rule, index }) => (
            <PolicyRuleRow key={rule.id} {...{ rule, index, rules, canEdit, onMove, openEdit, setDeleteIndex, setDetailRow, t, tc }} />
          ))}
        </TableBody>
        </Table>
      ) : (
        <div className="flex flex-col items-center gap-3 px-4 py-8 text-center" role="status">
          <p className="max-w-prose text-sm text-muted-foreground">{tc('rulesEmpty')}</p>
          {canEdit && <Button type="button" size="sm" variant="outline" onClick={openCreate}><Plus className="mr-1.5 size-4" />{tc('addRule')}</Button>}
        </div>
      )}
      <SubscriptionTablePagination
        pageIndex={currentPage}
        pageSize={pageSize}
        total={rowCount}
        onPageChange={setPageIndex}
        onPageSizeChange={size => { setPageSize(size); setPageIndex(0) }}
      />
    </div>
  )
}

type EditPolicyRuleProps = RuleLabels & Pick<Props, 'canEdit' | 'onEditMessages'> & {
  editorOpen: boolean
  setEditorOpen: (open: boolean) => void
  editingIndex: number | null
  draft: ResponseRule | null
  setDraftField: SetDraftField
  errors: string[]
  saveRule: () => void
}
function EditPolicyRuleDialog(props: EditPolicyRuleProps) {
  const { editorOpen, setEditorOpen, editingIndex, draft, setDraftField, errors, saveRule, onEditMessages, canEdit, t, tc } = props
  return (
    <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editingIndex === null ? tc('addRule') : t('edit')}</DialogTitle>
          <DialogDescription>{tc('rulesDesc')}</DialogDescription>
        </DialogHeader>
        {draft && (
          <div className="space-y-4">
            <label className="block space-y-1.5 text-sm">
              <span>{tc('name')}</span>
              <Input value={draft.name} maxLength={80} disabled={!canEdit} onChange={event => setDraftField('name', event.target.value)} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1.5 text-sm">
                <span>{tc('matchType')}</span>
                <Select value={draft.ua_match} onValueChange={value => setDraftField('ua_match', value as PolicyMatch)} disabled={!canEdit}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="contains">{tc('contains')}</SelectItem>
                    <SelectItem value="prefix">{tc('prefix')}</SelectItem>
                    <SelectItem value="exact">{tc('exact')}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="block space-y-1.5 text-sm">
                <span>{tc('uaLabel')}</span>
                <Input value={draft.ua_value} maxLength={128} dir="ltr" placeholder="Happ / 2.0" disabled={!canEdit} onChange={event => setDraftField('ua_value', event.target.value)} />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span>{tc('reasonLabel')}</span>
                <Select value={draft.reason} onValueChange={value => setDraftField('reason', value as PolicyReason)} disabled={!canEdit}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {POLICY_REASONS.map(reason => <SelectItem key={reason} value={reason}>{tc(`reason.${reason}`, { defaultValue: reasonLabel(reason) })}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              <label className="block space-y-1.5 text-sm">
                <span>{tc('responseLabel')}</span>
                <Select value={/^happ(?:$|\/)/i.test(draft.ua_value) ? 'notice_200' : draft.mode} onValueChange={value => setDraftField('mode', value as PolicyMode)} disabled={!canEdit || /^happ(?:$|\/)/i.test(draft.ua_value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="http_error">{tc('httpError')}</SelectItem>
                    <SelectItem value="notice_200">{tc('notice200')}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <span className="text-sm">{tc('ruleActive')}</span>
              <Switch checked={draft.active !== false} disabled={!canEdit} onCheckedChange={active => setDraftField('active', active)} />
            </div>
            {draft.mode === 'notice_200' && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm text-muted-foreground">{t('accessEditor.happ')}</p>
                  <SubscriptionInfoHint content={tc('noticeSecurity')} />
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => onEditMessages(draft.reason)}>{tc('editMessages')}</Button>
              </div>
            )}
            <ResponseRuleHeadersEditor
              headers={draft.response_headers ?? {}}
              disabled={!canEdit}
              onChange={response_headers => setDraftField('response_headers', response_headers)}
            />
            {errors.length > 0 && (
              <div role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
                {errors.map((error, index) => <p key={index}>{error}</p>)}
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>{t('cancel')}</Button>
          {canEdit && <Button type="button" onClick={saveRule}>{t('accessEditor.apply')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type PolicyRuleDetailProps = RuleLabels & RuleTableActions & Pick<Props, 'canEdit'> & {
  detailRow: RuleRow | null
}
function PolicyRuleDetailDialog({ detailRow, canEdit, setDetailRow, setDeleteIndex, openEdit, t, tc }: PolicyRuleDetailProps) {
  return (
    <Dialog open={detailRow !== null} onOpenChange={open => { if (!open) setDetailRow(null) }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>{t('subscriptionAccess.ui.responsePolicy.ruleDetails')}</DialogTitle></DialogHeader>
        {detailRow && (
          <dl className="divide-y rounded-md border text-sm">
            {[
              [tc('name'), detailRow.rule.name],
              [tc('matchType'), tc(detailRow.rule.ua_match)],
              [tc('uaLabel'), detailRow.rule.ua_value || '—'],
              [tc('reasonLabel'), tc(`reason.${detailRow.rule.reason}`, { defaultValue: reasonLabel(detailRow.rule.reason) })],
              [tc('responseLabel'), detailRow.rule.mode === 'notice_200' || /^happ(?:$|\/)/i.test(detailRow.rule.ua_value) ? tc('notice200') : tc('httpError')],
              [tc('ruleActive'), detailRow.rule.active === false ? t('subscriptionAccess.ui.webhooks.statusDisabled') : t('subscriptionAccess.ui.webhooks.statusEnabled')],
            ].map(([label, value]) => (
              <div key={label} className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-all">{value}</dd>
              </div>
            ))}
            <div className="space-y-2 px-3 py-3">
              <dt className="text-muted-foreground">{t('settings.subscriptions.responseHeaders.title')}</dt>
              <dd className="space-y-2">
                {Object.entries(detailRow.rule.response_headers || {}).length
                  ? Object.entries(detailRow.rule.response_headers || {}).map(([name, value]) => (
                    <div key={name} className="rounded-md bg-muted/40 p-2">
                      <p className="font-mono text-xs font-medium">{name}</p>
                      <p className="break-all font-mono text-xs text-muted-foreground">{value || '—'}</p>
                    </div>
                  ))
                  : <span className="text-muted-foreground">—</span>}
              </dd>
            </div>
          </dl>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>{t('subscriptionAccess.ui.close')}</Button>
          {canEdit && <Button type="button" variant="destructive" onClick={() => { setDeleteIndex(detailRow?.index ?? null); setDetailRow(null) }}>{t('delete')}</Button>}
          {canEdit && <Button type="button" onClick={() => detailRow && openEdit(detailRow.index)}>{t('edit')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SubscriptionResponsePolicyRules({
  rules,
  canEdit,
  onAdd,
  onUpdate,
  onRemove,
  onMove,
  onEditMessages,
}: Props) {
  const { t } = useTranslation()
  const tc = (key: string, options?: Record<string, unknown>) => t(`subscriptionResponsePolicy.ui.${key}`, options)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [detailRow, setDetailRow] = useState<{ rule: ResponseRule; index: number } | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const [draft, setDraft] = useState<ResponseRule | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)

  const rows = useMemo(() => rules.map((rule, index) => ({ rule, index })), [rules])
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const openCreate = () => {
    setEditingIndex(null)
    setDraft({
      id: `rule-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`,
      name: tc('addRuleName'),
      ua_match: 'contains',
      ua_value: '',
      reason: 'device_limit',
      mode: 'http_error',
      active: true,
      response_headers: {},
    })
    setErrors([])
    setEditorOpen(true)
  }

  const openEdit = (index: number) => {
    const rule = rules[index]
    if (!rule) return
    setEditingIndex(index)
    setDraft({ ...rule, response_headers: { ...(rule.response_headers ?? {}) } })
    setErrors([])
    setDetailRow(null)
    setEditorOpen(true)
  }

  const saveRule = () => {
    if (!draft) return
    const problems: string[] = []
    if (!draft.name.trim() || draft.name.length > 80) problems.push(tc('validation.name', { defaultValue: 'Name must contain 1–80 characters.' }))
    if (draft.ua_value.length > 128) problems.push(tc('validation.uaTooLong', { defaultValue: 'User-Agent value is too long.' }))
    setErrors(problems)
    if (problems.length) return
    if (editingIndex === null) onAdd(draft)
    else onUpdate(editingIndex, draft)
    setEditorOpen(false)
  }

  const setDraftField = <K extends keyof ResponseRule>(key: K, value: ResponseRule[K]) => {
    setDraft(current => current ? { ...current, [key]: value } : current)
    setErrors([])
  }

  return (
    <section className="space-y-4" data-testid="subscription-response-policy-rules">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-base font-semibold">{tc('rulesTitle')}</h3>
          <Badge variant="secondary">{rules.length}</Badge>
          <SubscriptionInfoHint content={tc('rulesDesc')} />
        </div>
        {canEdit && (
          <Button type="button" onClick={openCreate}>
            <Plus className="mr-1.5 size-4" />{tc('addRule')}
          </Button>
        )}
      </div>

      <PolicyRulesTable {...{ visibleRows, currentPage, pageSize, rowCount: rows.length, openCreate, setPageIndex, setPageSize,
        rules, canEdit, onMove, openEdit, setDeleteIndex, setDetailRow, t, tc }} />
      <EditPolicyRuleDialog {...{ editorOpen, setEditorOpen, editingIndex, draft, setDraftField, errors, saveRule, onEditMessages, canEdit, t, tc }} />
      <PolicyRuleDetailDialog {...{ detailRow, canEdit, setDetailRow, setDeleteIndex, openEdit, t, tc }} />

      <AlertDialog open={deleteIndex !== null} onOpenChange={open => { if (!open) setDeleteIndex(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('delete')}?</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.responsePolicy.deleteRuleConfirm')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (deleteIndex !== null) onRemove(deleteIndex); setDeleteIndex(null) }}>{t('delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
