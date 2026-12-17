import { SubscriptionApplicationSheet } from './subscription-application-sheet'
import { SubscriptionInfoHint } from './subscription-info-hint'
import { SubscriptionTablePagination } from './subscription-table-pagination'
import { platformOptions, PlatformIcon } from './subscription-application-shared'
import type { SubscriptionApplicationFormData } from '../model/subscription-settings-schema'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { MoreHorizontal, Plus, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

type ApplicationField = { id: string }
type ApplicationRow = { id: string; index: number; application: SubscriptionApplicationFormData }

type Props = {
  applicationFields: ApplicationField[]
  applications: SubscriptionApplicationFormData[]
  onMove: (from: number, to: number) => void
  onLoadOrReset: () => void
  onAdd: (application: SubscriptionApplicationFormData) => void
  onUpdate: (index: number, application: SubscriptionApplicationFormData) => void
  onRemove: (index: number) => void
  isSaving: boolean
}

type Translate = ReturnType<typeof useTranslation>['t']

function ApplicationDirectoryRow({ row, t, setDetailRow, openEdit, onMove, applicationCount, setDeleteIndex, platformLabel }: {
  row: ApplicationRow; t: Translate; setDetailRow: (row: ApplicationRow) => void; openEdit: (index: number) => void
  onMove: Props['onMove']; applicationCount: number; setDeleteIndex: (index: number) => void; platformLabel: (platform: string) => string
}) {
  return (
    <TableRow className="cursor-pointer" onClick={() => setDetailRow(row)}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <PlatformIcon platform={row.application.platform} />
          </span>
          <div className="min-w-0">
            <Button type="button" variant="link" className="h-auto max-w-full justify-start p-0 text-left text-sm font-medium" onClick={event => { event.stopPropagation(); setDetailRow(row) }}>
              <span className="truncate">{row.application.name || t('settings.subscriptions.applications.application')}</span>
            </Button>
            <p className="text-xs text-muted-foreground">{platformLabel(row.application.platform)}</p>
          </div>
        </div>
      </TableCell>
      <TableCell>
        {row.application.recommended
          ? <Badge variant="secondary">{t('settings.subscriptions.applications.recommended')}</Badge>
          : <span className="text-muted-foreground">—</span>}
      </TableCell>
      <TableCell><Badge variant="outline">{row.application.download_links?.length ?? 0}</Badge></TableCell>
      <TableCell className="text-right" onClick={event => event.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDetailRow(row)}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openEdit(row.index)}>{t('edit')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={row.index === 0} onSelect={() => onMove(row.index, row.index - 1)}>
              {t('subscriptionAccess.ui.applications.moveUp', { defaultValue: 'Move up' })}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={row.index === applicationCount - 1} onSelect={() => onMove(row.index, row.index + 1)}>
              {t('subscriptionAccess.ui.applications.moveDown', { defaultValue: 'Move down' })}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteIndex(row.index)}>{t('delete')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

function ApplicationDirectory({ visibleRows, t, setDetailRow, openEdit, onMove, applicationCount, setDeleteIndex, platformLabel, openCreate,
  currentPage, pageSize, total, setPageIndex, setPageSize }: {
  visibleRows: ApplicationRow[]; t: Translate; setDetailRow: (row: ApplicationRow) => void; openEdit: (index: number) => void
  onMove: Props['onMove']; applicationCount: number; setDeleteIndex: (index: number) => void; platformLabel: (platform: string) => string
  openCreate: () => void; currentPage: number; pageSize: number; total: number
  setPageIndex: (index: number) => void; setPageSize: (size: number) => void
}) {
  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('settings.subscriptions.applications.application')}</TableHead>
            <TableHead className="w-[150px]">{t('settings.subscriptions.applications.recommended')}</TableHead>
            <TableHead className="w-[120px]">{t('settings.subscriptions.applications.downloadLinks')}</TableHead>
            <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map(row => (
            <ApplicationDirectoryRow key={row.id} {...{ row, t, setDetailRow, openEdit, onMove, applicationCount, setDeleteIndex, platformLabel }} />
          ))}
          {visibleRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={4}>
                <div className="py-8 text-center">
                  <p className="text-sm font-medium">{t('settings.subscriptions.applications.noApplications')}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{t('settings.subscriptions.applications.noApplicationsDescription')}</p>
                  <Button type="button" size="sm" className="mt-3" variant="outline" onClick={openCreate}>
                    <Plus className="mr-1.5 size-4" />{t('settings.subscriptions.applications.addApplication')}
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

function ApplicationDetailsDialog({ detailRow, setDetailRow, t, platformLabel, setDeleteIndex, openEdit }: {
  detailRow: ApplicationRow | null; setDetailRow: (row: ApplicationRow | null) => void; t: Translate
  platformLabel: (platform: string) => string; setDeleteIndex: (index: number) => void; openEdit: (index: number) => void
}) {
  return (
    <Dialog open={detailRow !== null} onOpenChange={open => { if (!open) setDetailRow(null) }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('subscriptionAccess.ui.applications.details', { defaultValue: 'Application details' })}</DialogTitle>
          <DialogDescription>{detailRow?.application.name}</DialogDescription>
        </DialogHeader>
        {detailRow && (
          <dl className="divide-y rounded-md border text-sm">
            {[
              [t('settings.subscriptions.applications.name'), detailRow.application.name],
              [t('settings.subscriptions.applications.platform'), platformLabel(detailRow.application.platform)],
              [t('settings.subscriptions.applications.importUrl'), detailRow.application.import_url || '—'],
              [t('settings.subscriptions.applications.recommended'), detailRow.application.recommended ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')],
              [t('settings.subscriptions.applications.showWhenHwidEnabled'), detailRow.application.show_when_hwid_enabled ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')],
            ].map(([label, value]) => (
              <div key={label} className="grid gap-1 px-3 py-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-all">{value}</dd>
              </div>
            ))}
            <div className="space-y-2 px-3 py-3">
              <dt className="text-muted-foreground">{t('settings.subscriptions.applications.downloadLinks')}</dt>
              <dd className="space-y-2">
                {(detailRow.application.download_links || []).map((link, index) => (
                  <div key={`${link.language}-${index}`} className="rounded-md bg-muted/40 p-2">
                    <p className="font-medium">{link.name} <span className="text-xs font-normal text-muted-foreground">· {link.language}</span></p>
                    <p className="break-all font-mono text-xs">{link.url}</p>
                  </div>
                ))}
              </dd>
            </div>
          </dl>
        )}
        <DialogFooter>
          <Button type="button" variant="destructive" className="sm:mr-auto" onClick={() => { if (detailRow) { setDeleteIndex(detailRow.index); setDetailRow(null) } }}>{t('delete')}</Button>
          <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>{t('subscriptionAccess.ui.close')}</Button>
          <Button type="button" onClick={() => detailRow && openEdit(detailRow.index)}>{t('edit')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ApplicationConfirmationDialogs({ deleteIndex, setDeleteIndex, onRemove, resetOpen, setResetOpen, onLoadOrReset, t }: Pick<Props, 'onRemove' | 'onLoadOrReset'> & {
  deleteIndex: number | null; setDeleteIndex: (index: number | null) => void; resetOpen: boolean
  setResetOpen: (open: boolean) => void; t: Translate
}) {
  return (
    <>
      <AlertDialog open={deleteIndex !== null} onOpenChange={open => { if (!open) setDeleteIndex(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionAccess.ui.applications.deleteTitle', { defaultValue: 'Delete application?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.applications.deleteConfirm', { defaultValue: 'This application will be removed from the unsaved configuration.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (deleteIndex !== null) onRemove(deleteIndex); setDeleteIndex(null) }}>
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.subscriptions.applications.resetToDefault', { defaultValue: 'Reset applications?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.applications.resetConfirm', { defaultValue: 'The current application list will be replaced by the standard set.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { onLoadOrReset(); setResetOpen(false) }}>
              {t('settings.subscriptions.applications.resetToDefault', { defaultValue: 'Reset to defaults' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

export function SubscriptionApplicationsSection({
  applicationFields,
  applications,
  onMove,
  onLoadOrReset,
  onAdd,
  onUpdate,
  onRemove,
  isSaving,
}: Props) {
  const { t } = useTranslation()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [detailRow, setDetailRow] = useState<ApplicationRow | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)

  const rows = useMemo<ApplicationRow[]>(() => applications.map((application, index) => ({
    id: applicationFields[index]?.id ?? String(index),
    index,
    application,
  })), [applications, applicationFields])
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const platformLabel = (platform: string) => {
    const option = platformOptions.find(item => item.value === platform)
    return option ? t(option.label) : platform
  }

  const openCreate = () => {
    setEditingIndex(null)
    setEditorOpen(true)
  }

  const openEdit = (index: number) => {
    if (!applications[index]) return
    setEditingIndex(index)
    setDetailRow(null)
    setEditorOpen(true)
  }

  const selectedApplication = editingIndex === null ? undefined : applications[editingIndex]

  return (
    <section className="space-y-4" data-testid="subscription-applications">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-base font-semibold">{t('settings.subscriptions.applications.title')}</h3>
          <Badge variant="secondary">{applications.length}</Badge>
          <SubscriptionInfoHint content={t('settings.subscriptions.applications.description')} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => setResetOpen(true)} disabled={isSaving}>
            <RotateCcw className="mr-1.5 size-4" />
            {applications.length === 0
              ? t('settings.subscriptions.applications.loadDefaults', { defaultValue: 'Load defaults' })
              : t('settings.subscriptions.applications.resetToDefault', { defaultValue: 'Reset to defaults' })}
          </Button>
          <Button type="button" onClick={openCreate} disabled={isSaving}>
            <Plus className="mr-1.5 size-4" />{t('settings.subscriptions.applications.addApplication')}
          </Button>
        </div>
      </div>

      <ApplicationDirectory applicationCount={applications.length} total={rows.length}
        {...{ visibleRows, t, setDetailRow, openEdit, setDeleteIndex, platformLabel, openCreate, currentPage, pageSize, setPageIndex, setPageSize }}
        onMove={(from, to) => { onMove(from, to); setPageIndex(currentPage) }} />

      <SubscriptionApplicationSheet
        variant={editingIndex === null ? 'create' : 'edit'}
        open={editorOpen}
        onOpenChange={setEditorOpen}
        application={selectedApplication}
        isSaving={isSaving}
        onConfirm={application => {
          if (editingIndex === null) onAdd(application)
          else onUpdate(editingIndex, application)
        }}
      />

      <ApplicationDetailsDialog {...{ detailRow, setDetailRow, t, platformLabel, setDeleteIndex, openEdit }} />

      <ApplicationConfirmationDialogs {...{ deleteIndex, setDeleteIndex, onRemove, resetOpen, setResetOpen, onLoadOrReset, t }} />
    </section>
  )
}
