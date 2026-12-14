import { SubscriptionInfoHint } from './subscription-info-hint'
import { isValidIconUrl, languageOptions, platformOptions, PlatformIcon } from '@/features/subscriptions/components/subscription-application-shared'
import { subscriptionApplicationSchema, type SubscriptionApplicationFormData } from './subscription-settings-schema'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { zodResolver } from '@hookform/resolvers/zod'
import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

const emptyApplicationDefaults: SubscriptionApplicationFormData = {
  name: '',
  icon_url: '',
  import_url: '',
  description: { fa: '', en: '', ru: '', zh: '' },
  recommended: false,
  show_when_hwid_enabled: false,
  platform: 'android',
  download_links: [{ name: '', url: '', language: 'en' }],
}

function cloneApplication(app: SubscriptionApplicationFormData): SubscriptionApplicationFormData {
  return {
    ...app,
    description: { ...(app.description || {}) },
    download_links: (app.download_links || []).map(link => ({ ...link })),
  }
}

export type SubscriptionApplicationSheetProps = {
  variant: 'create' | 'edit'
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: (app: SubscriptionApplicationFormData) => void
  isSaving: boolean
  application?: SubscriptionApplicationFormData
}

export function SubscriptionApplicationSheet({
  variant,
  open,
  onOpenChange,
  onConfirm,
  isSaving,
  application,
}: SubscriptionApplicationSheetProps) {
  const { t } = useTranslation()
  const [selectedLanguage, setSelectedLanguage] = useState('en')
  const [iconBroken, setIconBroken] = useState(false)
  const isEdit = variant === 'edit'

  const form = useForm<SubscriptionApplicationFormData>({
    resolver: zodResolver(subscriptionApplicationSchema),
    defaultValues: emptyApplicationDefaults,
    mode: 'onSubmit',
  })
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'download_links' })
  const iconUrl = form.watch('icon_url')
  const description = form.watch('description') || {}

  useEffect(() => {
    if (!open) return
    form.reset(cloneApplication(application ?? emptyApplicationDefaults))
    setSelectedLanguage('en')
    setIconBroken(false)
  }, [open, application, form])

  const submit = form.handleSubmit(values => {
    const parsed = subscriptionApplicationSchema.safeParse(values)
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? t('validation.formHasErrors', { defaultValue: 'Please fix the form errors before submitting' }))
      return
    }
    onConfirm(cloneApplication(parsed.data))
    onOpenChange(false)
  })

  return (
    <Dialog open={open} onOpenChange={value => { if (!isSaving) onOpenChange(value) }}>
      <DialogContent className="flex max-h-[92dvh] w-[calc(100vw-1rem)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:w-full">
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <div className="flex items-center gap-2">
            <DialogTitle>{isEdit ? t('settings.subscriptions.applications.editApplication') : t('settings.subscriptions.applications.addApplication')}</DialogTitle>
            <SubscriptionInfoHint content={isEdit ? t('settings.subscriptions.applications.sheetDescription') : t('settings.subscriptions.applications.addSheetDescription')} />
          </div>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={event => { event.stopPropagation(); void submit(event) }} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('settings.subscriptions.applications.name')}</FormLabel>
                      <FormControl><Input {...field} maxLength={32} placeholder={t('settings.subscriptions.applications.namePlaceholder')} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="platform"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('settings.subscriptions.applications.platform')}</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                        <SelectContent>
                          {platformOptions.map(option => (
                            <SelectItem key={option.value} value={option.value}>
                              <span className="flex items-center gap-2"><PlatformIcon platform={option.value} />{t(option.label)}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="icon_url"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center gap-1.5">
                        <FormLabel>{t('settings.subscriptions.applications.iconUrl', { defaultValue: 'Icon URL' })}</FormLabel>
                        <SubscriptionInfoHint content={t('settings.subscriptions.applications.iconUrlDescription', { defaultValue: 'Optional. Shown next to the application name.' })} />
                      </div>
                      <FormControl>
                        <div className="flex items-center gap-2">
                          <Input {...field} value={field.value ?? ''} dir="ltr" placeholder="https://example.com/icon.png" onChange={event => { field.onChange(event); setIconBroken(false) }} />
                          {iconUrl && !iconBroken && isValidIconUrl(iconUrl) ? (
                            <img src={iconUrl} alt="" className="size-9 shrink-0 rounded-md border object-cover" onError={() => setIconBroken(true)} />
                          ) : null}
                        </div>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="import_url"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center gap-1.5">
                        <FormLabel>{t('settings.subscriptions.applications.importUrl')}</FormLabel>
                        <SubscriptionInfoHint content={t('settings.subscriptions.applications.importUrlDescription')} />
                      </div>
                      <FormControl><Input {...field} value={field.value ?? ''} dir="ltr" placeholder={t('settings.subscriptions.applications.importUrlPlaceholder')} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <section className="space-y-3 border-t pt-4">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-medium">{t('subscriptionAccess.ui.applications.descriptionLabel')}</h3>
                  <SubscriptionInfoHint content={t('subscriptionAccess.ui.applications.descriptionHelp', { defaultValue: 'Optional localized description shown on the subscription page.' })} />
                </div>
                <Tabs value={selectedLanguage} onValueChange={setSelectedLanguage}>
                  <TabsList className="h-auto flex-wrap">
                    {languageOptions.map(option => (
                      <TabsTrigger key={option.value} value={option.value} className="gap-1.5">
                        <span>{option.icon}</span><span>{option.label}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  {languageOptions.map(option => (
                    <TabsContent key={option.value} value={option.value} className="mt-3">
                      <Textarea
                        rows={3}
                        maxLength={300}
                        value={description[option.value] ?? ''}
                        onChange={event => form.setValue('description', { ...description, [option.value]: event.target.value }, { shouldDirty: true, shouldValidate: true })}
                        placeholder={t('settings.subscriptions.applications.descriptionPlaceholder', { lang: option.label })}
                      />
                    </TabsContent>
                  ))}
                </Tabs>
              </section>

              <section className="grid gap-3 border-t pt-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="recommended"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between gap-3 rounded-md border p-3">
                      <div className="space-y-1">
                        <FormLabel>{t('settings.subscriptions.applications.recommended')}</FormLabel>
                        <p className="text-xs text-muted-foreground">{t('settings.subscriptions.applications.recommendedDescription')}</p>
                      </div>
                      <FormControl><Switch checked={Boolean(field.value)} onCheckedChange={field.onChange} /></FormControl>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="show_when_hwid_enabled"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between gap-3 rounded-md border p-3">
                      <div className="space-y-1">
                        <FormLabel>{t('settings.subscriptions.applications.showWhenHwidEnabled')}</FormLabel>
                        <p className="text-xs text-muted-foreground">{t('settings.subscriptions.applications.showWhenHwidEnabledDescription')}</p>
                      </div>
                      <FormControl><Switch checked={Boolean(field.value)} onCheckedChange={field.onChange} /></FormControl>
                    </FormItem>
                  )}
                />
              </section>

              <section className="space-y-3 border-t pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-medium">{t('settings.subscriptions.applications.downloadLinks')}</h3>
                    <SubscriptionInfoHint content={t('subscriptionAccess.ui.applications.downloadLinksDescription', { defaultValue: 'At least one download link is required for every application.' })} />
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => append({ name: '', url: '', language: 'en' })}>
                    <Plus className="mr-1.5 size-4" />{t('settings.subscriptions.applications.addDownloadLink')}
                  </Button>
                </div>

                <div className="space-y-3">
                  {fields.map((field, index) => (
                    <div key={field.id} className="grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_120px_36px]">
                      <FormField
                        control={form.control}
                        name={`download_links.${index}.name`}
                        render={({ field: input }) => (
                          <FormItem className="min-w-0">
                            <FormLabel>{t('settings.subscriptions.applications.downloadLinkName', { defaultValue: 'Link name' })}</FormLabel>
                            <FormControl><Input {...input} placeholder={t('settings.subscriptions.applications.downloadLinkNamePlaceholder')} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name={`download_links.${index}.url`}
                        render={({ field: input }) => (
                          <FormItem className="min-w-0">
                            <FormLabel>{t('settings.subscriptions.applications.downloadLinkUrl', { defaultValue: 'URL' })}</FormLabel>
                            <FormControl><Input {...input} dir="ltr" placeholder={t('settings.subscriptions.applications.downloadLinkUrlPlaceholder')} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name={`download_links.${index}.language`}
                        render={({ field: input }) => (
                          <FormItem className="min-w-0">
                            <FormLabel>{t('subscriptionAccess.ui.applications.language')}</FormLabel>
                            <Select value={input.value} onValueChange={input.onChange}>
                              <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                              <SelectContent>
                                {languageOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <div className="flex items-end justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t('remove', { defaultValue: 'Remove' })}
                          disabled={fields.length <= 1}
                          onClick={() => remove(index)}
                          className="text-destructive"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  {form.formState.errors.download_links?.message && <p className="text-sm text-destructive">{String(form.formState.errors.download_links.message)}</p>}
                </div>
              </section>
            </div>

            <DialogFooter className="shrink-0 border-t px-6 py-4">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>{t('cancel')}</Button>
              <Button type="submit" disabled={isSaving}>{isSaving ? t('saving') : isEdit ? t('save') : t('create')}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
