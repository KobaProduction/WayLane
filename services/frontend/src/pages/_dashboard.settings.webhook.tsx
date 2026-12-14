import { useForm, useFieldArray, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSettingsContext } from './_dashboard.settings'
import { SubscriptionInfoHint } from '@/features/subscriptions/components/subscription-info-hint'
import { SubscriptionTablePagination } from '@/features/subscriptions/components/subscription-table-pagination'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { MoreHorizontal, Plus, Target, Webhook } from 'lucide-react'

const webhookSettingsSchema = z.object({
  enable: z.boolean().default(false),
  webhooks: z.array(z.object({
    url: z.string().url('Please enter a valid URL'),
    secret: z.string().min(1, 'Secret is required'),
  })).default([]),
  days_left: z.array(z.number().min(0).max(365)).default([]),
  usage_percent: z.array(z.number().min(1).max(100)).default([]),
  timeout: z.number().min(1).max(300).default(30),
  recurrent: z.number().min(1).max(24).default(3),
  proxy_url: z.string().url('Please enter a valid URL').optional().or(z.literal('')),
})

type WebhookSettingsFormInput = z.input<typeof webhookSettingsSchema>
type WebhookInfo = NonNullable<WebhookSettingsFormInput['webhooks']>[number]
type WebhookRow = WebhookInfo & { id: string; index: number }
type ThresholdKind = 'days_left' | 'usage_percent'
type ThresholdRow = { id: string; index: number; value: number }

function hostLabel(value: string) {
  try { return new URL(value).host } catch { return value }
}

function ThresholdCrudSection({
  kind,
  values,
  onChange,
}: {
  kind: ThresholdKind
  values: number[]
  onChange: (values: number[]) => void
}) {
  const { t } = useTranslation()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [detailRow, setDetailRow] = useState<ThresholdRow | null>(null)
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null)
  const [draftValue, setDraftValue] = useState(kind === 'days_left' ? '7' : '80')
  const [valueError, setValueError] = useState('')
  const [pageIndex, setPageIndex] = useState(0)
  const [pageSize, setPageSize] = useState(10)
  const days = kind === 'days_left'
  const min = days ? 0 : 1
  const max = days ? 365 : 100
  const title = days ? t('settings.webhook.triggers.daysLeft.title') : t('settings.webhook.triggers.usagePercent.title')
  const description = days ? t('settings.webhook.triggers.daysLeft.description') : t('settings.webhook.triggers.usagePercent.description')
  const unit = days ? t('subscriptionAccess.ui.notifications.triggers.unitDays', { defaultValue: 'days before expiry' }) : '%'

  const rows = useMemo<ThresholdRow[]>(() => values.map((value, index) => ({
    id: `${index}-${value}`,
    index,
    value,
  })), [values])
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const currentPage = Math.min(pageIndex, pageCount - 1)
  const visibleRows = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const openCreate = () => {
    setEditingIndex(null)
    setDraftValue(days ? '7' : '80')
    setValueError('')
    setEditorOpen(true)
  }

  const openEdit = (index: number) => {
    setEditingIndex(index)
    setDraftValue(String(values[index] ?? min))
    setValueError('')
    setDetailRow(null)
    setEditorOpen(true)
  }

  const saveValue = () => {
    const value = Number(draftValue)
    if (!Number.isInteger(value) || value < min || value > max) {
      setValueError(t('subscriptionAccess.ui.notifications.triggers.rangeError', { min, max, defaultValue: 'Enter a whole number between {{min}} and {{max}}.' }))
      return
    }
    if (values.some((existing, index) => index !== editingIndex && existing === value)) {
      setValueError(t('subscriptionAccess.ui.notifications.triggers.duplicate', { defaultValue: 'This threshold already exists.' }))
      return
    }
    const next = [...values]
    if (editingIndex === null) next.push(value)
    else next[editingIndex] = value
    onChange(next)
    setEditorOpen(false)
  }

  const removeValue = () => {
    if (deleteIndex === null) return
    onChange(values.filter((_value, index) => index !== deleteIndex))
    setDeleteIndex(null)
  }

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
          total={rows.length}
          onPageChange={setPageIndex}
          onPageSizeChange={size => { setPageSize(size); setPageIndex(0) }}
        />
      </div>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editingIndex === null ? t('subscriptionAccess.ui.notifications.triggers.add') : t('subscriptionAccess.ui.notifications.triggers.edit')}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <label className="block space-y-1.5 text-sm">
            <span>{title}</span>
            <Input
              type="number"
              min={min}
              max={max}
              step={1}
              value={draftValue}
              onChange={event => { setDraftValue(event.target.value); setValueError('') }}
            />
            {valueError && <span className="text-xs text-destructive">{valueError}</span>}
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>{t('cancel')}</Button>
            <Button type="button" onClick={saveValue}>{t('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={detailRow !== null} onOpenChange={open => { if (!open) setDetailRow(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
          {detailRow && (
            <div className="rounded-md border px-3 py-3 text-sm">
              <p className="text-muted-foreground">{t('subscriptionAccess.ui.notifications.triggers.value', { defaultValue: 'Threshold' })}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums">{detailRow.value} {unit}</p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDetailRow(null)}>{t('subscriptionAccess.ui.close')}</Button>
            <Button type="button" variant="destructive" onClick={() => { setDeleteIndex(detailRow?.index ?? null); setDetailRow(null) }}>{t('delete')}</Button>
            <Button type="button" onClick={() => detailRow && openEdit(detailRow.index)}>{t('edit')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteIndex !== null} onOpenChange={open => { if (!open) setDeleteIndex(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionAccess.ui.notifications.triggers.deleteTitle', { defaultValue: 'Delete threshold?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.notifications.triggers.deleteConfirm', { defaultValue: 'This threshold will be removed from the unsaved configuration.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={removeValue}>{t('delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

export default function WebhookSettings() {
  const { t } = useTranslation()
  const { settings, isLoading, error, updateSettings, isSaving } = useSettingsContext()
  const [webhookEditorOpen, setWebhookEditorOpen] = useState(false)
  const [editingWebhookIndex, setEditingWebhookIndex] = useState<number | null>(null)
  const [detailWebhook, setDetailWebhook] = useState<WebhookRow | null>(null)
  const [deleteWebhookIndex, setDeleteWebhookIndex] = useState<number | null>(null)
  const [activeSection, setActiveSection] = useState('general')
  const [webhookPageIndex, setWebhookPageIndex] = useState(0)
  const [webhookPageSize, setWebhookPageSize] = useState(10)
  const [draftUrl, setDraftUrl] = useState('')
  const [draftSecret, setDraftSecret] = useState('')
  const [webhookError, setWebhookError] = useState('')
  const [discardOpen, setDiscardOpen] = useState(false)

  const form = useForm<WebhookSettingsFormInput>({
    resolver: zodResolver(webhookSettingsSchema),
    defaultValues: {
      enable: false,
      webhooks: [],
      days_left: [],
      usage_percent: [],
      timeout: 30,
      recurrent: 3,
      proxy_url: '',
    },
  })

  const {
    fields: webhookFields,
    append: appendWebhook,
    remove: removeWebhook,
    update: updateWebhook,
  } = useFieldArray({ control: form.control, name: 'webhooks' })

  const enableWebhook = useWatch({ control: form.control, name: 'enable' })
  const webhookValues = useWatch({ control: form.control, name: 'webhooks' }) || []
  const daysLeft = useWatch({ control: form.control, name: 'days_left' }) || []
  const usagePercent = useWatch({ control: form.control, name: 'usage_percent' }) || []
  const dirty = form.formState.isDirty

  useEffect(() => {
    if (settings?.webhook && !dirty) {
      const webhookData = settings.webhook
      form.reset({
        enable: webhookData.enable || false,
        webhooks: webhookData.webhooks || [],
        days_left: webhookData.days_left || [],
        usage_percent: webhookData.usage_percent || [],
        timeout: webhookData.timeout || 30,
        recurrent: webhookData.recurrent || 3,
        proxy_url: webhookData.proxy_url || '',
      })
    }
  }, [settings, form, dirty])

  const onSubmit = async (data: WebhookSettingsFormInput) => {
    try {
      await updateSettings({
        webhook: {
          ...data,
          enable: data.enable ?? false,
          days_left: data.days_left ?? [],
          usage_percent: data.usage_percent ?? [],
          timeout: data.timeout ?? 30,
          recurrent: data.recurrent ?? 3,
          proxy_url: data.proxy_url?.trim() || undefined,
          webhooks: (data.webhooks ?? []).map(webhook => ({
            url: webhook.url.trim(),
            secret: webhook.secret.trim(),
          })),
        },
      })
      form.reset(form.getValues())
    } catch {
      // Error handling is done in the parent settings context.
    }
  }

  const handleCancel = () => {
    if (!settings?.webhook) return
    const webhookData = settings.webhook
    form.reset({
      enable: webhookData.enable || false,
      webhooks: webhookData.webhooks || [],
      days_left: webhookData.days_left || [],
      usage_percent: webhookData.usage_percent || [],
      timeout: webhookData.timeout || 30,
      recurrent: webhookData.recurrent || 3,
      proxy_url: webhookData.proxy_url || '',
    })
  }

  const webhookRows: WebhookRow[] = webhookFields.map((field, index) => ({
    id: field.id,
    index,
    url: webhookValues[index]?.url ?? '',
    secret: webhookValues[index]?.secret ?? '',
  }))
  const webhookPageCount = Math.max(1, Math.ceil(webhookRows.length / webhookPageSize))
  const currentWebhookPage = Math.min(webhookPageIndex, webhookPageCount - 1)
  const visibleWebhookRows = webhookRows.slice(currentWebhookPage * webhookPageSize, (currentWebhookPage + 1) * webhookPageSize)

  const openCreateWebhook = () => {
    setEditingWebhookIndex(null)
    setDraftUrl('')
    setDraftSecret('')
    setWebhookError('')
    setWebhookEditorOpen(true)
  }

  const openEditWebhook = (index: number) => {
    const webhook = webhookValues[index]
    if (!webhook) return
    setEditingWebhookIndex(index)
    setDraftUrl(webhook.url)
    setDraftSecret('')
    setWebhookError('')
    setDetailWebhook(null)
    setWebhookEditorOpen(true)
  }

  const saveWebhook = () => {
    const existing = editingWebhookIndex === null ? null : webhookValues[editingWebhookIndex]
    const secret = draftSecret.trim() || existing?.secret || ''
    const parsed = z.object({
      url: z.string().url(t('validation.url', { defaultValue: 'Please enter a valid URL' })),
      secret: z.string().min(1, t('subscriptionAccess.ui.notifications.webhooks.secretRequired', { defaultValue: 'Secret is required.' })),
    }).safeParse({ url: draftUrl.trim(), secret })
    if (!parsed.success) {
      setWebhookError(parsed.error.issues[0]?.message ?? t('validation.formHasErrors', { defaultValue: 'Please fix the form errors before submitting' }))
      return
    }
    if (editingWebhookIndex === null) appendWebhook(parsed.data)
    else updateWebhook(editingWebhookIndex, parsed.data)
    setWebhookEditorOpen(false)
  }

  const removeWebhookFromDraft = () => {
    if (deleteWebhookIndex === null) return
    removeWebhook(deleteWebhookIndex)
    setDeleteWebhookIndex(null)
  }

  if (isLoading) {
    return <div className="w-full px-4 py-6"><p className="text-sm text-muted-foreground">{t('loading', { defaultValue: 'Loading…' })}</p></div>
  }

  if (error) {
    return <div className="flex min-h-[300px] items-center justify-center p-4"><p className="text-sm text-destructive">{t('settings.webhook.loadError', { defaultValue: 'Failed to load notification settings.' })}</p></div>
  }

  return (
    <div className="w-full min-w-0 px-4 py-4" data-testid="notification-webhook-settings">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="text-base font-semibold">{t('settings.webhook.title', { defaultValue: 'Notification webhooks' })}</h2>
              <Badge variant={enableWebhook ? 'secondary' : 'outline'}>{enableWebhook ? t('subscriptionAccess.ui.webhooks.statusEnabled') : t('subscriptionAccess.ui.webhooks.statusDisabled')}</Badge>
              <SubscriptionInfoHint content={t('settings.webhook.general.description')} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={!dirty || isSaving} onClick={() => setDiscardOpen(true)}>{t('cancel')}</Button>
              <Button type="submit" disabled={!dirty || isSaving}>{isSaving ? t('saving') : t('save')}</Button>
            </div>
          </div>

          <Tabs value={activeSection} onValueChange={setActiveSection} className="min-w-0">
            <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto">
              <TabsTrigger value="general">{t('subscriptionAccess.ui.notifications.tabs.general')}</TabsTrigger>
              <TabsTrigger value="webhooks">{t('subscriptionAccess.ui.notifications.tabs.webhooks')}</TabsTrigger>
              <TabsTrigger value="triggers">{t('subscriptionAccess.ui.notifications.tabs.triggers')}</TabsTrigger>
            </TabsList>

            <TabsContent value="general" className="space-y-4 pt-4">
              <FormField
                control={form.control}
                name="enable"
                render={({ field }) => (
                  <FormItem className="flex items-center justify-between gap-3 rounded-md border px-3 py-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <Webhook className="size-4 shrink-0 text-muted-foreground" />
                      <FormLabel className="mb-0">{t('settings.webhook.general.enable')}</FormLabel>
                      <SubscriptionInfoHint content={t('settings.webhook.general.enableDescription')} />
                    </div>
                    <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                  </FormItem>
                )}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="timeout"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center gap-2">
                        <FormLabel>{t('settings.webhook.general.timeout')}</FormLabel>
                        <SubscriptionInfoHint content={t('settings.webhook.general.timeoutDescription')} />
                      </div>
                      <FormControl>
                        <Input type="number" min={1} max={300} step={1} value={String(field.value ?? 30)} onChange={event => field.onChange(Number(event.target.value) || 30)} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="recurrent"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center gap-2">
                        <FormLabel>{t('settings.webhook.general.recurrent')}</FormLabel>
                        <SubscriptionInfoHint content={t('settings.webhook.general.recurrentDescription')} />
                      </div>
                      <FormControl>
                        <Input type="number" min={1} max={24} step={1} value={String(field.value ?? 3)} onChange={event => field.onChange(Number(event.target.value) || 3)} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="proxy_url"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <div className="flex items-center gap-2">
                        <FormLabel>{t('settings.webhook.general.proxyUrl')}</FormLabel>
                        <SubscriptionInfoHint content={t('settings.webhook.general.proxyUrlDescription')} />
                      </div>
                      <FormControl><Input {...field} value={field.value ?? ''} dir="ltr" placeholder="http://proxy.example.com:8080" /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </TabsContent>

            <TabsContent value="webhooks" className="space-y-4 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold">{t('settings.webhook.webhooks.title')}</h3>
                  <Badge variant="secondary">{webhookRows.length}</Badge>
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
                    {visibleWebhookRows.map(row => (
                      <TableRow key={row.id} className="cursor-pointer" onClick={() => setDetailWebhook(row)}>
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
                    ))}
                    {webhookRows.length === 0 && (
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
                  pageIndex={currentWebhookPage}
                  pageSize={webhookPageSize}
                  total={webhookRows.length}
                  onPageChange={setWebhookPageIndex}
                  onPageSizeChange={size => { setWebhookPageSize(size); setWebhookPageIndex(0) }}
                />
              </div>

            </TabsContent>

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
          </Tabs>
        </form>
      </Form>

      <Dialog open={webhookEditorOpen} onOpenChange={setWebhookEditorOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingWebhookIndex === null
              ? t('settings.webhook.webhooks.add')
              : t('subscriptionAccess.ui.notifications.webhooks.edit', { defaultValue: 'Edit webhook' })}</DialogTitle>
            <DialogDescription>{t('settings.webhook.webhooks.description')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1.5 text-sm">
              <span>{t('settings.webhook.webhooks.url')}</span>
              <Input value={draftUrl} onChange={event => { setDraftUrl(event.target.value); setWebhookError('') }} placeholder="https://example.com/webhook" dir="ltr" />
              {webhookError && <span className="text-xs text-destructive">{webhookError}</span>}
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="flex items-center gap-2">
                {t('settings.webhook.webhooks.secret')}
                <SubscriptionInfoHint content={t('subscriptionAccess.ui.notifications.webhooks.secretDescription', { defaultValue: 'Used to authenticate outbound notifications.' })} />
              </span>
              <Input type="password" value={draftSecret} onChange={event => { setDraftSecret(event.target.value); setWebhookError('') }} placeholder={t('settings.webhook.webhooks.secretPlaceholder')} autoComplete="new-password" />
              {editingWebhookIndex !== null && <span className="text-xs text-muted-foreground">{t('subscriptionAccess.ui.notifications.webhooks.secretKeep', { defaultValue: 'Leave blank to keep the current secret.' })}</span>}
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setWebhookEditorOpen(false)}>{t('cancel')}</Button>
            <Button type="button" onClick={saveWebhook}>{t('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={detailWebhook !== null} onOpenChange={open => { if (!open) setDetailWebhook(null) }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader><DialogTitle>{t('subscriptionAccess.ui.notifications.webhooks.details', { defaultValue: 'Webhook details' })}</DialogTitle></DialogHeader>
          {detailWebhook && (
            <dl className="divide-y rounded-md border text-sm">
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('settings.webhook.webhooks.url')}</dt>
                <dd className="break-all font-mono text-xs">{detailWebhook.url}</dd>
              </div>
              <div className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{t('settings.webhook.webhooks.secret')}</dt>
                <dd>{detailWebhook.secret ? t('subscriptionAccess.ui.notifications.webhooks.secretConfigured', { defaultValue: 'Configured' }) : t('subscriptionAccess.ui.notifications.webhooks.secretMissing', { defaultValue: 'Missing' })}</dd>
              </div>
            </dl>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDetailWebhook(null)}>{t('subscriptionAccess.ui.close')}</Button>
            <Button type="button" variant="destructive" onClick={() => { setDeleteWebhookIndex(detailWebhook?.index ?? null); setDetailWebhook(null) }}>{t('delete')}</Button>
            <Button type="button" onClick={() => detailWebhook && openEditWebhook(detailWebhook.index)}>{t('edit')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteWebhookIndex !== null} onOpenChange={open => { if (!open) setDeleteWebhookIndex(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionAccess.ui.notifications.webhooks.deleteTitle', { defaultValue: 'Delete webhook?' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionAccess.ui.notifications.webhooks.deleteConfirm', { defaultValue: 'This endpoint will be removed from the unsaved configuration.' })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={removeWebhookFromDraft}>{t('delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('subscriptionDeviceEvents.ui.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('subscriptionDeviceEvents.ui.discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('subscriptionDeviceEvents.ui.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { handleCancel(); setDiscardOpen(false) }}>{t('subscriptionDeviceEvents.ui.discardLoad')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
