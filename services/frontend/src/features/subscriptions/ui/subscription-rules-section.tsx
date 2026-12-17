import { Responses } from './access-response-presets'
import { Textarea } from '@/shared/ui/textarea'
import { configFormatOptions } from './config-format-options'
import { ResponseRuleHeadersEditor } from './response-rule-headers-editor'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { SubscriptionTablePagination } from './subscription-table-pagination'
import type { SubscriptionRuleFormData } from '../model/subscription-settings-schema'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { MoreHorizontal, Plus, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

type RuleField = { id: string }
type RuleRow = SubscriptionRuleFormData & { rowId: string; index: number }

type Props = {
  ruleFields: RuleField[]
  rules: SubscriptionRuleFormData[]
  onMove: (from: number, to: number) => void
  onResetToDefault: () => void
  onAddRule: (rule: SubscriptionRuleFormData) => void
  onUpdateRule: (index: number, rule: SubscriptionRuleFormData) => void
  onRemoveRule: (index: number) => void
}

type Translate = ReturnType<typeof useTranslation>['t']
type RuleTarget = SubscriptionRuleFormData['target']
type FormatLabel = (target: RuleTarget) => string
type RuleTableActions = {
  onMove: Props['onMove']
  setDetailRow: (value: RuleRow | null) => void
  openEdit: (row: RuleRow) => void
  setDeleteIndex: (index: number | null) => void
  formatLabel: FormatLabel
  t: Translate
}
type HeaderMap = Record<string, string>

function validRulePatterns(patterns: string[]) {
  try {
    for (const expression of patterns) new RegExp(expression)
    return true
  } catch {
    return false
  }
}

function normalizeRuleHeaders(headers: HeaderMap, t: Translate) {
  const values: HeaderMap = {}
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim()
    if (!name) continue
    if (name.toLowerCase() === 'new-url') {
      toast.error(t('subscriptionLinks.reserved'))
      return null
    }
    if (Object.keys(values).some(existing => existing.toLowerCase() === name.toLowerCase())) {
      toast.error(t('subscriptionAccess.ui.responseHeaders.duplicate', { defaultValue: 'Header names must be unique.' }))
      return null
    }
    values[name] = rawValue.trim()
  }
  return values
}

function clientRuleForSave(client: Partial<SubscriptionRuleFormData>, pattern: string, target: RuleTarget, headers: HeaderMap, t: Translate, setPatternError: (message: string) => void): SubscriptionRuleFormData | null {
  const normalized = pattern.trim()
  if (!normalized) {
    setPatternError(t('subscriptionAccess.ui.rules.patternRequired', { defaultValue: 'Pattern is required.' }))
    return null
  }
  if (!validRulePatterns([normalized, ...(client.patterns ?? [])])) {
    setPatternError(t('subscriptionAccess.ui.rules.patternInvalid', { defaultValue: 'Enter a valid regular expression.' }))
    return null
  }
  const response_headers = normalizeRuleHeaders(headers, t)
  if (!response_headers) return null
  return { ...client, patterns: client.patterns?.map(x => x.trim()).filter(Boolean), pattern: normalized, target, response_headers }
}

type ClientRuleRowProps = RuleTableActions & { row: RuleRow; rowCount: number }
function ClientRuleRow({ row, rowCount, onMove, openEdit, setDeleteIndex, setDetailRow, formatLabel, t }: ClientRuleRowProps) {
  return (
  <TableRow className="cursor-pointer" onClick={() => setDetailRow(row)}>
    <TableCell className="text-muted-foreground tabular-nums">{row.index + 1}</TableCell>
    <TableCell>
      <Button
        type="button"
        variant="link"
        dir="ltr"
        className="h-auto w-full max-w-[34rem] justify-start p-0 text-left font-mono text-xs font-normal"
        onClick={event => {
          event.stopPropagation()
          openEdit(row)
        }}
      >
        <span className="block min-w-0 truncate">
          {row.name ? row.name + ' · ' : ''}
          {row.pattern}
        </span>
      </Button>
    </TableCell>
    <TableCell>
      <Badge variant="outline">{formatLabel(row.target)}</Badge>
    </TableCell>
    <TableCell>
      {Object.keys(row.response_headers || {}).length ? (
        <Badge variant="secondary">{Object.keys(row.response_headers || {}).length}</Badge>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </TableCell>
    <TableCell className="text-right" onClick={event => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setDetailRow(row)}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openEdit(row)}>{t('edit')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={row.index === 0} onSelect={() => onMove(row.index, row.index - 1)}>
            {t('subscriptionAccess.ui.rules.moveUp', { defaultValue: 'Move up' })}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={row.index === rowCount - 1} onSelect={() => onMove(row.index, row.index + 1)}>
            {t('subscriptionAccess.ui.rules.moveDown', { defaultValue: 'Move down' })}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteIndex(row.index)}>
            {t('delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </TableCell>
  </TableRow>
  )
}

type ClientRulesTableProps = RuleTableActions & {
  visibleRows: RuleRow[]
  currentPage: number
  pageSize: number
  rowCount: number
  openCreate: () => void
  setPageIndex: (index: number) => void
  setPageSize: (size: number) => void
}
function ClientRulesTable(props: ClientRulesTableProps) {
  const { visibleRows, currentPage, pageSize, rowCount, openCreate, setPageIndex, setPageSize,
    onMove, openEdit, setDeleteIndex, setDetailRow, formatLabel, t } = props
  const columns: Array<{ key: string; label: string; className?: string }> = [
    {
      key: 'priority',
      label: t('subscriptionAccess.ui.rules.priority'),
      className: 'w-[84px]',
    },
    {
      key: 'pattern',
      label: t('settings.subscriptions.rules.pattern'),
    },
    {
      key: 'target',
      label: t('settings.subscriptions.rules.target'),
      className: 'w-[180px]',
    },
    {
      key: 'headers',
      label: t('settings.subscriptions.rules.responseHeaders'),
      className: 'w-[130px]',
    },
    {
      key: 'actions',
      label: '',
      className: 'w-[56px]',
    },
  ] as const

  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map(column => (
              <TableHead key={column.key} className={column.className}>
                {column.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map(row => (
            <ClientRuleRow key={row.rowId} {...{ row, rowCount, onMove, openEdit, setDeleteIndex, setDetailRow, formatLabel, t }} />
          ))}
          {visibleRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={5}>
                <div className="py-8 text-center">
                  <p className="text-muted-foreground text-sm">{t('settings.subscriptions.rules.noRules')}</p>
                  <Button type="button" size="sm" variant="outline" className="mt-3" onClick={openCreate}>
                    <Plus className="mr-1.5 size-4" />
                    {t('settings.subscriptions.rules.addRule')}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <SubscriptionTablePagination
        pageIndex={currentPage}
        pageSize={pageSize}
        total={rowCount}
        onPageChange={setPageIndex}
        onPageSizeChange={size => {
          setPageSize(size)
          setPageIndex(0)
        }}
      />
    </div>
  )
}

type EditClientRuleProps = {
  editorOpen: boolean
  setEditorOpen: (open: boolean) => void
  editingIndex: number | null
  client: Partial<SubscriptionRuleFormData>
  setClient: (value: Partial<SubscriptionRuleFormData>) => void
  pattern: string
  setPattern: (value: string) => void
  target: RuleTarget
  setTarget: (value: RuleTarget) => void
  headers: HeaderMap
  setHeaders: (value: HeaderMap) => void
  patternError: string
  setPatternError: (message: string) => void
  saveRule: () => void
  t: Translate
}
function EditClientRuleDialog(props: EditClientRuleProps) {
  const { editorOpen, setEditorOpen, editingIndex, client, setClient, pattern, setPattern, target, setTarget,
    headers, setHeaders, patternError, setPatternError, saveRule, t } = props
  return (
    <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>{editingIndex === null ? t('settings.subscriptions.rules.addRule') : t('edit')}</DialogTitle>
            <SubscriptionInfoHint content={t('settings.subscriptions.rules.description')} />
          </div>
        </DialogHeader>
        <div className="space-y-4">
          <label className="block space-y-1.5 text-sm">
            <span>{t('settings.subscriptions.rules.pattern')}</span>
            <Input
              value={pattern}
              onChange={event => {
                setPattern(event.target.value)
                setPatternError('')
              }}
              placeholder={t('settings.subscriptions.rules.patternPlaceholder')}
              dir="ltr"
            />
            {patternError && <span className="text-destructive text-xs">{patternError}</span>}
          </label>
          <label className="block space-y-1.5 text-sm">
            <span>{t('settings.subscriptions.rules.target')}</span>
            <Select value={target} onValueChange={value => setTarget(value as SubscriptionRuleFormData['target'])}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {configFormatOptions.map(option => (
                  <SelectItem key={option.value} value={option.value}>
                    {t(option.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="block text-sm">
            {t('subscriptionResponsePolicy.ui.name')}
            <Input value={client.name ?? ''} maxLength={80} onChange={e => setClient({ ...client, name: e.target.value })} />
          </label>
          <label className="block text-sm">
            {t('accessEditor.patterns')}
            <Textarea dir="ltr" value={client.patterns?.join('\n') ?? ''} onChange={e => setClient({ ...client, patterns: e.target.value.split('\n') })} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!client.blocked} onChange={e => setClient({ ...client, blocked: e.target.checked })} />
            {t('subscriptionResponsePolicy.ui.reason.client_blocked')}
          </label>
          <ResponseRuleHeadersEditor headers={headers} disabled={false} onChange={setHeaders} />
          <p className="text-muted-foreground text-sm">{t('accessEditor.happ')}</p>
          <Responses
            rows={client.responses ?? []}
            happ={/happ|\[hh\]app/i.test(pattern) || /\[hh\]\[aa\]/i.test(pattern) || /^happ$/i.test(client.name ?? '')}
            onChange={responses => setClient({ ...client, responses })}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
            {t('cancel')}
          </Button>
          <Button type="button" onClick={saveRule}>
            {t('accessEditor.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type ClientRuleDetailProps = Omit<RuleTableActions, 'onMove'> & { detailRow: RuleRow | null }
function ClientRuleDetailDialog({ detailRow, setDetailRow, setDeleteIndex, openEdit, formatLabel, t }: ClientRuleDetailProps) {
  return (
    <Dialog
      open={detailRow !== null}
      onOpenChange={open => {
        if (!open) setDetailRow(null)
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('subscriptionAccess.ui.rules.details', { defaultValue: 'Rule details' })}</DialogTitle>
        </DialogHeader>
        {detailRow && (
          <dl className="divide-y rounded-md border text-sm">
            <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{t('settings.subscriptions.rules.pattern')}</dt>
              <dd>
                <code dir="ltr" className="break-all">
                  {detailRow.pattern}
                </code>
              </dd>
            </div>
            <div className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{t('settings.subscriptions.rules.target')}</dt>
              <dd>{formatLabel(detailRow.target)}</dd>
            </div>
            <div className="space-y-2 px-3 py-3">
              <dt className="text-muted-foreground">{t('settings.subscriptions.rules.responseHeaders')}</dt>
              <dd className="space-y-2">
                {Object.entries(detailRow.response_headers || {}).length ? (
                  Object.entries(detailRow.response_headers || {}).map(([name, value]) => (
                    <div key={name} className="bg-muted/40 rounded-md p-2">
                      <p className="font-mono text-xs font-medium">{name}</p>
                      <p className="text-muted-foreground font-mono text-xs break-all">{value || '—'}</p>
                    </div>
                  ))
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </dd>
            </div>
          </dl>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="destructive"
            className="sm:mr-auto"
            onClick={() => {
              if (detailRow) {
                setDeleteIndex(detailRow.index)
                setDetailRow(null)
              }
            }}
          >
            {t('delete')}
          </Button>
          <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>
            {t('subscriptionAccess.ui.close')}
          </Button>
          <Button type="button" onClick={() => detailRow && openEdit(detailRow)}>
            {t('edit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type RuleConfirmationsProps = Pick<Props, 'onRemoveRule' | 'onResetToDefault'> & {
  deleteIndex: number | null
  setDeleteIndex: (index: number | null) => void
  resetOpen: boolean
  setResetOpen: (open: boolean) => void
  t: Translate
}
function RuleConfirmations({ deleteIndex, setDeleteIndex, resetOpen, setResetOpen, onRemoveRule, onResetToDefault, t }: RuleConfirmationsProps) {
  return (
    <>
      <AlertDialog
        open={deleteIndex !== null}
        onOpenChange={open => {
          if (!open) setDeleteIndex(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionAccess.ui.rules.deleteTitle', { defaultValue: 'Delete rule?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.rules.deleteConfirm', { defaultValue: 'This rule will be removed from the unsaved configuration.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteIndex !== null) onRemoveRule(deleteIndex)
                setDeleteIndex(null)
              }}
            >
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.subscriptions.resetToDefault', { defaultValue: 'Reset to defaults' })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('subscriptionAccess.ui.rules.resetConfirm', { defaultValue: 'The current rule order and custom rules will be replaced by the standard set.' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onResetToDefault()
                setResetOpen(false)
              }}
            >
              {t('settings.subscriptions.resetToDefault', { defaultValue: 'Reset to defaults' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

export function SubscriptionRulesSection({ ruleFields, rules, onMove, onResetToDefault, onAddRule, onUpdateRule, onRemoveRule }: Props) {
  const { t } = useTranslation()
  const [client, setClient] = useState<Partial<SubscriptionRuleFormData>>({})
  const [editorOpen, setEditorOpen] = useState(false)
  const [detailRow, setDetailRow] = useState<RuleRow | null>(null)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [pattern, setPattern] = useState('')
  const [target, setTarget] = useState<SubscriptionRuleFormData['target']>('links')
  const [headers, setHeaders] = useState<Record<string, string>>({})
  const [patternError, setPatternError] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)

  const rows = useMemo<RuleRow[]>(
    () =>
      rules.map((rule, index) => ({
        ...rule,
        rowId: ruleFields[index]?.id ?? String(index),
        index,
      })),
    [rules, ruleFields],
  )
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const formatLabel = (value: SubscriptionRuleFormData['target']) => {
    const option = configFormatOptions.find(item => item.value === value)
    return option ? t(option.label) : value
  }

  const openCreate = () => {
    setClient({})
    setEditingIndex(null)
    setPattern('')
    setTarget('links')
    setHeaders({})
    setPatternError('')
    setEditorOpen(true)
  }

  const openEdit = (row: RuleRow) => {
    setClient(rules[row.index])
    setEditingIndex(row.index)
    setPattern(row.pattern)
    setTarget(row.target)
    setHeaders({ ...(row.response_headers || {}) })
    setPatternError('')
    setDetailRow(null)
    setEditorOpen(true)
  }

  const saveRule = () => {
    const next = clientRuleForSave(client, pattern, target, headers, t, setPatternError)
    if (!next) return
    if (editingIndex === null) onAddRule(next)
    else onUpdateRule(editingIndex, next)
    setEditorOpen(false)
  }

  return (
    <section className="space-y-4" data-testid="subscription-client-rules">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-base font-semibold">{t('settings.subscriptions.rules.title')}</h3>
          <Badge variant="secondary">{rules.length}</Badge>
          <SubscriptionInfoHint content={t('settings.subscriptions.rules.description')} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => setResetOpen(true)}>
            <RotateCcw className="mr-1.5 size-4" />
            {t('settings.subscriptions.resetToDefault', { defaultValue: 'Reset to defaults' })}
          </Button>
          <Button type="button" onClick={openCreate}>
            <Plus className="mr-1.5 size-4" />
            {t('settings.subscriptions.rules.addRule')}
          </Button>
        </div>
      </div>

      <ClientRulesTable {...{ visibleRows, currentPage, pageSize, rowCount: rows.length, openCreate, setPageIndex, setPageSize,
        onMove, openEdit, setDeleteIndex, setDetailRow, formatLabel, t }} />
      <EditClientRuleDialog {...{ editorOpen, setEditorOpen, editingIndex, client, setClient, pattern, setPattern, target, setTarget,
        headers, setHeaders, patternError, setPatternError, saveRule, t }} />
      <ClientRuleDetailDialog {...{ detailRow, setDetailRow, setDeleteIndex, openEdit, formatLabel, t }} />
      <RuleConfirmations {...{ deleteIndex, setDeleteIndex, resetOpen, setResetOpen, onRemoveRule, onResetToDefault, t }} />
    </section>
  )
}
