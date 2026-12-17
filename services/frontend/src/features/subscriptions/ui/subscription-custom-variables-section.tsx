import { SubscriptionInfoHint } from './subscription-info-hint'
import { SubscriptionTablePagination } from './subscription-table-pagination'
import { customVariablesSchema, type SubscriptionSettingsForm } from '../model/subscription-settings-schema'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Input } from '@/shared/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { Textarea } from '@/shared/ui/textarea'
import { MoreHorizontal, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useWatch } from 'react-hook-form'

type VariableRow = { id: string; index: number; key: string; value: string }
type Props = { form: SubscriptionSettingsForm }

type Translate = ReturnType<typeof useTranslation>['t']

function VariableTableRow({ row, t, setDetailRow, openEdit, setDeleteIndex }: { row: VariableRow; t: Translate; setDetailRow: (row: VariableRow) => void; openEdit: (row: VariableRow) => void; setDeleteIndex: (id: number) => void }) {
  return (
    <TableRow className="cursor-pointer" onClick={() => setDetailRow(row)}>
      <TableCell>
        <Button type="button" variant="link" dir="ltr" className="h-auto max-w-full p-0 text-left font-mono text-xs font-normal" onClick={event => { event.stopPropagation(); setDetailRow(row) }}>
          <code className="max-w-[14rem] truncate rounded bg-muted px-1.5 py-0.5">{row.key}</code>
        </Button>
      </TableCell>
      <TableCell className="max-w-[32rem] truncate">{row.value || <span className="text-muted-foreground">—</span>}</TableCell>
      <TableCell className="text-right" onClick={event => event.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}><MoreHorizontal className="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDetailRow(row)}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openEdit(row)}>{t('edit')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteIndex(row.index)}>{t('delete')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

function VariableDirectory({ visibleRows, t, setDetailRow, openEdit, setDeleteIndex, openCreate, currentPage, pageSize, total, setPageIndex, setPageSize }: {
  visibleRows: VariableRow[]; t: Translate; setDetailRow: (row: VariableRow) => void; openEdit: (row: VariableRow) => void; setDeleteIndex: (id: number) => void
  openCreate: () => void; currentPage: number; pageSize: number; total: number; setPageIndex: (page: number) => void; setPageSize: (size: number) => void
}) {
  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('subscriptionAccess.ui.customVariables.key', { defaultValue: 'Key' })}</TableHead>
            <TableHead>{t('subscriptionAccess.ui.customVariables.value', { defaultValue: 'Value' })}</TableHead>
            <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map(row => (
            <VariableTableRow key={row.id} {...{ row, t, setDetailRow, openEdit, setDeleteIndex }} />
          ))}
          {visibleRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={3}>
                <div className="py-8 text-center">
                  <p className="text-sm text-muted-foreground">{t('settings.subscriptions.customVariables.empty')}</p>
                  <Button type="button" size="sm" variant="outline" className="mt-3" onClick={openCreate}>
                    <Plus className="mr-1.5 size-4" />{t('settings.subscriptions.customVariables.addVariable')}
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
        total={total}
        onPageChange={setPageIndex}
        onPageSizeChange={size => { setPageSize(size); setPageIndex(0) }}
      />
    </div>
  )
}

function VariableDialogs({
  t, editorOpen, setEditorOpen, editingIndex, draftKey, setDraftKey, keyError, setKeyError, draftValue, setDraftValue,
  saveVariable, detailRow, setDetailRow, deleteIndex, setDeleteIndex, openEdit, removeVariable
}: {
  t: Translate; editorOpen: boolean; setEditorOpen: (open: boolean) => void; editingIndex: number | null
  draftKey: string; setDraftKey: (name: string) => void; keyError: string; setKeyError: (error: string) => void
  draftValue: string; setDraftValue: (value: string) => void; saveVariable: () => void
  detailRow: VariableRow | null; setDetailRow: (row: VariableRow | null) => void
  deleteIndex: number | null; setDeleteIndex: (id: number | null) => void; openEdit: (row: VariableRow) => void; removeVariable: () => void
}) {
  return (
    <>
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <DialogTitle>{editingIndex === null
                ? t('settings.subscriptions.customVariables.addVariable')
                : t('subscriptionAccess.ui.customVariables.edit')}</DialogTitle>
              <SubscriptionInfoHint content={t('settings.subscriptions.customVariables.description')} />
            </div>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1.5 text-sm">
              <span>{t('subscriptionAccess.ui.customVariables.key', { defaultValue: 'Key' })}</span>
              <Input value={draftKey} onChange={event => { setDraftKey(event.target.value.toUpperCase()); setKeyError('') }} placeholder="MY_VARIABLE" dir="ltr" maxLength={64} />
              {keyError && <span className="text-xs text-destructive">{keyError}</span>}
              <span className="text-xs text-muted-foreground">{t('subscriptionAccess.ui.customVariables.keyFormat', { defaultValue: 'Uppercase letters, numbers and underscores. Built-in keys are reserved.' })}</span>
            </label>
            <label className="block space-y-1.5 text-sm">
              <span>{t('subscriptionAccess.ui.customVariables.value', { defaultValue: 'Value' })}</span>
              <Textarea value={draftValue} onChange={event => setDraftValue(event.target.value)} rows={3} maxLength={512} />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>{t('cancel')}</Button>
            <Button type="button" onClick={saveVariable}>{t('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={detailRow !== null} onOpenChange={open => { if (!open) setDetailRow(null) }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t('subscriptionAccess.ui.customVariables.details', { defaultValue: 'Variable details' })}</DialogTitle>
          </DialogHeader>
          {detailRow && (
            <dl className="divide-y rounded-md border text-sm">
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('subscriptionAccess.ui.customVariables.key', { defaultValue: 'Key' })}</dt>
                <dd><code dir="ltr">{detailRow.key}</code></dd>
              </div>
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('subscriptionAccess.ui.customVariables.value', { defaultValue: 'Value' })}</dt>
                <dd className="break-all">{detailRow.value || '—'}</dd>
              </div>
            </dl>
          )}
          <DialogFooter>
            <Button type="button" variant="destructive" className="sm:mr-auto" onClick={() => { if (detailRow) { setDeleteIndex(detailRow.index); setDetailRow(null) } }}>{t('delete')}</Button>
            <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>{t('subscriptionAccess.ui.close')}</Button>
            <Button type="button" onClick={() => detailRow && openEdit(detailRow)}>{t('edit')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteIndex !== null} onOpenChange={open => { if (!open) setDeleteIndex(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionAccess.ui.customVariables.deleteTitle', { defaultValue: 'Delete variable?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.customVariables.deleteConfirm', { defaultValue: 'This variable will be removed from the unsaved configuration.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={removeVariable}>{t('delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function variableSchemaError(t: Translate, issue: string | undefined) {
  if (issue === 'Duplicate custom variable') return t('settings.subscriptions.customVariables.duplicateKey')
  if (issue === 'Custom variable conflicts with a built-in variable') return t('settings.subscriptions.customVariables.builtinConflict')
  return t('subscriptionAccess.ui.customVariables.invalidKey', { defaultValue: 'Use an uppercase key containing letters, numbers and underscores.' })
}

function variableFieldError(t: Translate, key: string, value: string) {
  if (!key) return t('validation.required', { field: t('subscriptionAccess.ui.customVariables.key', { defaultValue: 'Key' }) })
  if (key.length > 64) return t('subscriptionAccess.ui.customVariables.keyMax', { defaultValue: 'Maximum 64 characters.' })
  if (value.length > 512) return t('subscriptionAccess.ui.customVariables.valueMax', { defaultValue: 'Maximum 512 characters.' })
  return null
}

export function SubscriptionCustomVariablesSection({ form }: Props) {
  const { t } = useTranslation()
  const variables = useWatch({ control: form.control, name: 'custom_variables' }) || []
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [detailRow, setDetailRow] = useState<VariableRow | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const [draftKey, setDraftKey] = useState('')
  const [draftValue, setDraftValue] = useState('')
  const [keyError, setKeyError] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)

  const rows = useMemo<VariableRow[]>(() => variables.map((variable, index) => ({
    id: `${index}-${variable.key || 'variable'}`,
    index,
    key: variable.key || '',
    value: variable.value || '',
  })), [variables])
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const openCreate = () => {
    setEditingIndex(null)
    setDraftKey('')
    setDraftValue('')
    setKeyError('')
    setEditorOpen(true)
  }

  const openEdit = (row: VariableRow) => {
    setEditingIndex(row.index)
    setDraftKey(row.key)
    setDraftValue(row.value)
    setKeyError('')
    setDetailRow(null)
    setEditorOpen(true)
  }

  const saveVariable = () => {
    const key = draftKey.trim().toUpperCase()
    const value = draftValue.trim()
    const next = [...variables]
    if (editingIndex === null) next.push({ key, value })
    else next[editingIndex] = { key, value }

    const parsed = customVariablesSchema.safeParse(next)
    if (!parsed.success) return setKeyError(variableSchemaError(t, parsed.error.issues[0]?.message))
    const error = variableFieldError(t, key, value)
    if (error !== null) return setKeyError(error)
    form.setValue('custom_variables', parsed.data, { shouldDirty: true, shouldValidate: true })
    setEditorOpen(false)
  }

  const removeVariable = () => {
    if (deleteIndex === null) return
    form.setValue('custom_variables', variables.filter((_item, index) => index !== deleteIndex), { shouldDirty: true, shouldValidate: true })
    setDeleteIndex(null)
  }

  return (
    <section className="space-y-4" data-testid="subscription-custom-variables">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-base font-semibold">{t('settings.subscriptions.customVariables.title')}</h3>
          <Badge variant="secondary">{variables.length}</Badge>
          <SubscriptionInfoHint content={t('settings.subscriptions.customVariables.description')} />
        </div>
        <Button type="button" onClick={openCreate}>
          <Plus className="mr-1.5 size-4" />{t('settings.subscriptions.customVariables.addVariable')}
        </Button>
      </div>

      <VariableDirectory total={rows.length} {...{ visibleRows, t, setDetailRow, openEdit, setDeleteIndex, openCreate, currentPage, pageSize, setPageIndex, setPageSize }} />

      <VariableDialogs {...{ t, editorOpen, setEditorOpen, editingIndex, draftKey, setDraftKey, keyError, setKeyError, draftValue, setDraftValue, saveVariable, detailRow, setDetailRow, deleteIndex, setDeleteIndex, openEdit, removeVariable }} />
    </section>
  )
}
