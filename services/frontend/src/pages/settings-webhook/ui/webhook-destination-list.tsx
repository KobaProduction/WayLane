import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Plus, Target } from 'lucide-react'
import { SubscriptionInfoHint, SubscriptionTablePagination } from '@/features/subscriptions'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { TabsContent } from '@/shared/ui/tabs'
import type { WebhookDestinations, WebhookRow } from '../model/use-webhook-destinations'

function hostLabel(value: string) {
  try { return new URL(value).host } catch { return value }
}
function WebhookDestinationRow({ row, model }: { row: WebhookRow; model: WebhookDestinations }) {
  const { t } = useTranslation()
  const { openEditWebhook, setDetailWebhook, setDeleteWebhookIndex } = model
  return (
    <TableRow className="cursor-pointer" onClick={() => setDetailWebhook(row)}>
      <TableCell>
        <Button type="button" variant="link" className="h-auto p-0 text-left font-medium" onClick={event => { event.stopPropagation(); setDetailWebhook(row) }}>{t('settings.webhook.webhooks.webhook')} #{row.index + 1}</Button>
        <p className="text-xs text-muted-foreground">{hostLabel(row.url)}</p>
      </TableCell>
      <TableCell>
        {row.secret
          ? <Badge variant="secondary">{t('subscriptionAccess.ui.notifications.webhooks.secretConfigured', { defaultValue: 'Configured' })}</Badge>
          : <Badge variant="outline">{t('subscriptionAccess.ui.notifications.webhooks.secretMissing', { defaultValue: 'Missing' })}</Badge>}
      </TableCell>
      <TableCell className="text-right" onClick={event => event.stopPropagation()}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={t('actions', { defaultValue: 'Actions' })}><MoreHorizontal className="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDetailWebhook(row)}>{t('view', { defaultValue: 'View' })}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openEditWebhook(row.index)}>{t('edit')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteWebhookIndex(row.index)}>{t('delete')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

export function WebhookDestinationList({ model }: { model: WebhookDestinations }) {
  const { t } = useTranslation()
  const { openCreateWebhook, pagination } = model
  const { currentPage, pageSize, total, visibleRows, setPageIndex, changePageSize } = pagination
  return (
    <TabsContent value="webhooks" className="space-y-4 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-semibold">{t('settings.webhook.webhooks.title')}</h3>
          <Badge variant="secondary">{total}</Badge>
          <SubscriptionInfoHint content={t('settings.webhook.webhooks.description')} />
        </div>
        <Button type="button" onClick={openCreateWebhook}>
          <Plus className="mr-1.5 size-4" />{t('settings.webhook.webhooks.add')}
        </Button>
      </div>
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('settings.webhook.webhooks.webhook')}</TableHead>
              <TableHead className="w-[160px]">{t('settings.webhook.webhooks.secret')}</TableHead>
              <TableHead className="w-[56px] text-right">{t('actions', { defaultValue: 'Actions' })}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map(row => <WebhookDestinationRow key={row.id} row={row} model={model} />)}
            {total === 0 && (
              <TableRow>
                <TableCell colSpan={3}>
                  <div className="py-8 text-center">
                    <Target className="mx-auto size-7 text-muted-foreground" />
                    <p className="mt-2 text-sm text-muted-foreground">{t('settings.webhook.webhooks.empty')}</p>
                    <Button type="button" size="sm" variant="outline" className="mt-3" onClick={openCreateWebhook}>
                      <Plus className="mr-1.5 size-4" />{t('settings.webhook.webhooks.add')}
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
          onPageSizeChange={changePageSize}
        />
      </div>

    </TabsContent>
  )
}
