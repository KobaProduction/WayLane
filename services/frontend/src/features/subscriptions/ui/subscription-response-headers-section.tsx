import { withCustomVariableDefaults, type SubscriptionSettingsForm } from '../model/subscription-settings-schema'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { SubscriptionTablePagination } from './subscription-table-pagination'
import { CustomVariablesPopover } from '@/entities/subscription'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { Textarea } from '@/shared/ui/textarea'
import { MoreHorizontal, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useWatch } from 'react-hook-form'

type HeaderRow = { id: string; name: string; value: string }
type Props = { form: SubscriptionSettingsForm }

type Translate = ReturnType<typeof useTranslation>['t']

function HeaderTableRow({ row, t, setDetailRow, openEdit, setDeleteName }: { row: HeaderRow; t: Translate; setDetailRow: (row: HeaderRow) => void; openEdit: (row: HeaderRow) => void; setDeleteName: (id: string) => void }) {
  return (
    <TableRow className="cursor-pointer" onClick={() => setDetailRow(row)}>
      <TableCell>
        <Button type="button" variant="link" dir="ltr" className="h-auto max-w-full p-0 text-left font-mono text-xs font-normal" onClick={event => { event.stopPropagation(); setDetailRow(row) }}>
          <code className="max-w-[14rem] truncate rounded bg-muted px-1.5 py-0.5">{row.name}</code>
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
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteName(row.name)}>{t('delete')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

function HeaderDirectory({ visibleRows, t, setDetailRow, openEdit, setDeleteName, currentPage, pageSize, total, setPageIndex, setPageSize }: {
  visibleRows: HeaderRow[]; t: Translate; setDetailRow: (row: HeaderRow) => void; openEdit: (row: HeaderRow) => void; setDeleteName: (id: string) => void
  currentPage: number; pageSize: number; total: number; setPageIndex: (page: number) => void; setPageSize: (size: number) => void
}) {
  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('settings.subscriptions.responseHeaders.headerName')}</TableHead>
            <TableHead>{t('settings.subscriptions.responseHeaders.headerValue')}</TableHead>
            <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map(row => (
            <HeaderTableRow key={row.id} {...{ row, t, setDetailRow, openEdit, setDeleteName }} />
          ))}
          {visibleRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={3}>
                <div className="py-8 text-center text-sm text-muted-foreground">{t('settings.subscriptions.responseHeaders.noHeaders')}</div>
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

function HeaderDialogs({
  t, editorOpen, setEditorOpen, editingName, draftName, setDraftName, nameError, setNameError, draftValue, setDraftValue,
  saveHeader, detailRow, setDetailRow, deleteName, setDeleteName, openEdit, removeHeader
}: {
  t: Translate; editorOpen: boolean; setEditorOpen: (open: boolean) => void; editingName: string | null
  draftName: string; setDraftName: (name: string) => void; nameError: string; setNameError: (error: string) => void
  draftValue: string; setDraftValue: (value: string) => void; saveHeader: () => void
  detailRow: HeaderRow | null; setDetailRow: (row: HeaderRow | null) => void
  deleteName: string | null; setDeleteName: (id: string | null) => void; openEdit: (row: HeaderRow) => void; removeHeader: () => void
}) {
  return (
    <>
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingName
              ? t('subscriptionAccess.ui.responseHeaders.edit', { defaultValue: 'Edit response header' })
              : t('settings.subscriptions.responseHeaders.addHeader')}</DialogTitle>
            <DialogDescription>{t('settings.subscriptions.responseHeaders.description')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1.5 text-sm">
              <span>{t('settings.subscriptions.responseHeaders.headerName')}</span>
              <Input value={draftName} onChange={event => { setDraftName(event.target.value); setNameError('') }} placeholder="Cache-Control" dir="ltr" maxLength={64} />
              {nameError && <span className="text-xs text-destructive">{nameError}</span>}
            </label>
            <label className="block space-y-1.5 text-sm">
              <span>{t('settings.subscriptions.responseHeaders.headerValue')}</span>
              <Textarea value={draftValue} onChange={event => setDraftValue(event.target.value)} rows={3} maxLength={256} dir="ltr" />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>{t('cancel')}</Button>
            <Button type="button" onClick={saveHeader}>{t('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={detailRow !== null} onOpenChange={open => { if (!open) setDetailRow(null) }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader><DialogTitle>{t('subscriptionAccess.ui.responseHeaders.details', { defaultValue: 'Header details' })}</DialogTitle></DialogHeader>
          {detailRow && (
            <dl className="divide-y rounded-md border text-sm">
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('settings.subscriptions.responseHeaders.headerName')}</dt>
                <dd><code dir="ltr">{detailRow.name}</code></dd>
              </div>
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('settings.subscriptions.responseHeaders.headerValue')}</dt>
                <dd className="break-all font-mono text-xs">{detailRow.value || '—'}</dd>
              </div>
            </dl>
          )}
          <DialogFooter>
            <Button type="button" variant="destructive" className="sm:mr-auto" onClick={() => { if (detailRow) { setDeleteName(detailRow.name); setDetailRow(null) } }}>{t('delete')}</Button>
            <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>{t('subscriptionAccess.ui.close')}</Button>
            <Button type="button" onClick={() => detailRow && openEdit(detailRow)}>{t('edit')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteName !== null} onOpenChange={open => { if (!open) setDeleteName(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionAccess.ui.responseHeaders.deleteTitle', { defaultValue: 'Delete header?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.responseHeaders.deleteConfirm', { defaultValue: 'This header will be removed from the unsaved configuration.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={removeHeader}>{t('delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function headerNameError(t: Translate, name: string, headers: Record<string, unknown>, editingName: string | null) {
  if (!name) return t('validation.required', { field: t('settings.subscriptions.responseHeaders.headerName') })
  if (name.toLowerCase() === 'new-url') return t('subscriptionLinks.reserved')
  if (Object.keys(headers).some(existing => existing.toLowerCase() === name.toLowerCase() && existing !== editingName)) {
    return t('subscriptionAccess.ui.responseHeaders.duplicate', { defaultValue: 'This header already exists.' })
  }
  if (name.length > 64 || /[\r\n:]/.test(name)) {
    return t('subscriptionAccess.ui.responseHeaders.invalidName', { defaultValue: 'Use a valid HTTP header name (maximum 64 characters).' })
  }
  return null
}

export function SubscriptionResponseHeadersSection({ form }: Props) {
  const { t } = useTranslation()
  const headers = useWatch({ control: form.control, name: 'response_headers' }) || {}
  const placement = useWatch({ control: form.control, name: 'header_placement' }) || 'header'
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingName, setEditingName] = useState<string | null>(null)
  const [detailRow, setDetailRow] = useState<HeaderRow | null>(null)
  const [deleteName, setDeleteName] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftValue, setDraftValue] = useState('')
  const [nameError, setNameError] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)

  const rows = useMemo<HeaderRow[]>(() => Object.entries(headers).map(([name, value], index) => ({
    id: `${index}-${name}`,
    name,
    value: String(value ?? ''),
  })), [headers])
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const openCreate = () => {
    setEditingName(null)
    setDraftName('')
    setDraftValue('')
    setNameError('')
    setEditorOpen(true)
  }

  const openEdit = (row: HeaderRow) => {
    setEditingName(row.name)
    setDraftName(row.name)
    setDraftValue(row.value)
    setNameError('')
    setDetailRow(null)
    setEditorOpen(true)
  }

  const saveHeader = () => {
    const name = draftName.trim()
    const error = headerNameError(t, name, headers, editingName)
    if (error !== null) return setNameError(error)
    const next = { ...headers }
    if (editingName && editingName !== name) delete next[editingName]
    next[name] = draftValue
    form.setValue('response_headers', next, { shouldDirty: true, shouldValidate: true })
    setEditorOpen(false)
  }

  const removeHeader = () => {
    if (!deleteName) return
    const next = { ...headers }
    delete next[deleteName]
    form.setValue('response_headers', next, { shouldDirty: true, shouldValidate: true })
    setDeleteName(null)
  }

  return (
    <section className="space-y-4" data-testid="subscription-response-headers">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-base font-semibold">{t('settings.subscriptions.responseHeaders.title')}</h3>
          <SubscriptionInfoHint content={t('settings.subscriptions.responseHeaders.description')} />
          <CustomVariablesPopover customVariables={withCustomVariableDefaults(form.watch('custom_variables'))} side="top" align="start" sideOffset={6} />
        </div>
        <Button type="button" onClick={openCreate}>
          <Plus className="mr-1.5 size-4" />{t('settings.subscriptions.responseHeaders.addHeader')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b pb-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{t('subscriptionAccess.ui.headerPlacement.title', { defaultValue: 'Header placement' })}</span>
          <SubscriptionInfoHint content={t('subscriptionAccess.ui.headerPlacement.description', { defaultValue: 'Choose whether headers are sent as real HTTP headers or embedded in the subscription body.' })} />
        </div>
        <Select
          value={placement}
          onValueChange={value => form.setValue('header_placement', value as 'header' | 'body_start' | 'body_end', { shouldDirty: true, shouldValidate: true })}
        >
          <SelectTrigger className="w-full min-w-[220px] sm:w-[260px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="header">{t('subscriptionAccess.ui.headerPlacement.header', { defaultValue: 'HTTP header (default)' })}</SelectItem>
            <SelectItem value="body_start">{t('subscriptionAccess.ui.headerPlacement.bodyStart', { defaultValue: 'Body start' })}</SelectItem>
            <SelectItem value="body_end">{t('subscriptionAccess.ui.headerPlacement.bodyEnd', { defaultValue: 'Body end' })}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <HeaderDirectory total={rows.length} {...{ visibleRows, t, setDetailRow, openEdit, setDeleteName, currentPage, pageSize, setPageIndex, setPageSize }} />

      <HeaderDialogs {...{ t, editorOpen, setEditorOpen, editingName, draftName, setDraftName, nameError, setNameError, draftValue, setDraftValue, saveHeader, detailRow, setDetailRow, deleteName, setDeleteName, openEdit, removeHeader }} />
    </section>
  )
}
