import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Plus } from 'lucide-react'
import { SubscriptionInfoHint, SubscriptionTablePagination } from '@/features/subscriptions'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { TabsContent } from '@/shared/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { useThresholdCrud, type ThresholdCrud, type ThresholdProps } from '../model/use-threshold-crud'
import type { WebhookForm } from '../model/use-webhook-settings'
import { ThresholdDialogs } from './threshold-dialogs'

function ThresholdTable({ model }: { model: ThresholdCrud }) {
  const { t } = useTranslation()
  const { pagination, days, unit, setDetailRow, openEdit, setDeleteIndex } = model
  const { currentPage, pageSize, visibleRows, total, setPageIndex, changePageSize } = pagination
  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('subscriptionAccess.ui.notifications.triggers.value', { defaultValue: 'Threshold' })}</TableHead>
            <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleRows.map(row => (
            <TableRow key={row.id} className="cursor-pointer" onClick={() => setDetailRow(row)}>
              <TableCell className="font-medium tabular-nums"><Button type="button" variant="link" className="h-auto p-0 text-left font-medium" onClick={event => { event.stopPropagation(); setDetailRow(row) }}>{row.value} {unit}</Button></TableCell>
              <TableCell className="text-right" onClick={event => event.stopPropagation()}>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}><MoreHorizontal className="size-4" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setDetailRow(row)}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openEdit(row.index)}>{t('edit')}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteIndex(row.index)}>{t('delete')}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
            </TableRow>
          ))}
          {visibleRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={2}>
                <div className="py-6 text-center text-sm text-muted-foreground">
                  {days ? t('settings.webhook.triggers.daysLeft.empty') : t('settings.webhook.triggers.usagePercent.empty')}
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
        onPageSizeChange={changePageSize}
      />
    </div>
  )
}

function ThresholdCrudSection(props: ThresholdProps) {
  const { t } = useTranslation()
  const { kind, values } = props
  const model = useThresholdCrud(props, t)
  const { title, description, openCreate } = model
  return (
    <section className="space-y-3" data-testid={`webhook-threshold-${kind}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          <Badge variant="secondary">{values.length}</Badge>
          <SubscriptionInfoHint content={description} />
        </div>
        <Button type="button" size="sm" onClick={openCreate}>
          <Plus className="mr-1.5 size-4" />{t('subscriptionAccess.ui.notifications.triggers.add')}
        </Button>
      </div>
      <ThresholdTable model={model} />
      <ThresholdDialogs model={model} />
    </section>
  )
}

export function NotificationThresholds({ form, daysLeft, usagePercent }: {
  form: WebhookForm
  daysLeft: number[]
  usagePercent: number[]
}) {
  return (
    <TabsContent value="triggers" className="grid gap-6 pt-4 lg:grid-cols-2">
      <ThresholdCrudSection
        kind="days_left"
        values={daysLeft}
        onChange={values => form.setValue('days_left', values, { shouldDirty: true, shouldValidate: true })}
      />
      <ThresholdCrudSection
        kind="usage_percent"
        values={usagePercent}
        onChange={values => form.setValue('usage_percent', values, { shouldDirty: true, shouldValidate: true })}
      />
    </TabsContent>
  )
}
