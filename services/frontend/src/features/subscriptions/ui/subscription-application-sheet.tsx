import { isValidIconUrl, languageOptions, platformOptions, PlatformIcon } from './subscription-application-shared'
import { type SubscriptionSettingsForm, subscriptionApplicationSchema, type SubscriptionApplicationFormData, type SubscriptionFormData } from '../model/subscription-settings-schema'
import { Button } from '@/shared/ui/button'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/shared/ui/sheet'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Textarea } from '@/shared/ui/textarea'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { cn } from '@/shared/lib/utils'
import { zodResolver } from '@hookform/resolvers/zod'
import { Info, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useFieldArray, useForm, useFormContext, useFormState, useWatch, type Control, type FieldArrayPath, type FieldErrors, type FieldPath } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

function IconUrlInfoPopover() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'
  const description = t('settings.subscriptions.applications.iconUrlDescription', { defaultValue: 'Optional. Shown next to app name.' })

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="h-auto w-auto p-0 hover:bg-transparent" aria-label={description}>
          <Info className="text-muted-foreground h-3.5 w-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="text-muted-foreground w-[280px] p-3 text-xs leading-relaxed sm:w-[320px]" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
        {description}
      </PopoverContent>
    </Popover>
  )
}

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

export type SubscriptionApplicationSheetProps =
  | {
      variant: 'create'
      open: boolean
      onOpenChange: (open: boolean) => void
      onConfirm: (app: SubscriptionApplicationFormData) => void
      isSaving: boolean
    }
  | {
      variant: 'edit'
      form: SubscriptionSettingsForm
      applicationIndex: number
      rowId: string
      open: boolean
      onOpenChange: (open: boolean) => void
    }

export function SubscriptionApplicationSheet(props: SubscriptionApplicationSheetProps) {
  if (props.variant === 'create') {
    return <SubscriptionApplicationSheetCreate {...props} />
  }
  return <SubscriptionApplicationSheetEdit {...props} />
}

/** @deprecated Use `<SubscriptionApplicationSheet variant="create" ... />` */
export function SubscriptionAddApplicationDialog(props: Pick<Extract<SubscriptionApplicationSheetProps, { variant: 'create' }>, 'open' | 'onOpenChange' | 'onConfirm' | 'isSaving'>) {
  return <SubscriptionApplicationSheet variant="create" {...props} />
}

function SubscriptionApplicationSheetCreate({ open, onOpenChange, onConfirm, isSaving }: Extract<SubscriptionApplicationSheetProps, { variant: 'create' }>) {
  const { t } = useTranslation()
  const isRtl = useDirDetection() === 'rtl'
  const [iconBroken, setIconBroken] = useState(false)

  const form = useForm<SubscriptionApplicationFormData>({
    resolver: zodResolver(subscriptionApplicationSchema),
    defaultValues: emptyApplicationDefaults,
    mode: 'onSubmit',
  })

  const iconUrlWatch = form.watch('icon_url')
  useEffect(() => {
    setIconBroken(false)
  }, [iconUrlWatch])

  useEffect(() => {
    if (open) {
      form.reset(emptyApplicationDefaults)
    }
  }, [open, form])

  const onSubmit = (data: SubscriptionApplicationFormData) => {
    onConfirm(data)
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={isRtl ? 'left' : 'right'} className={cn('flex h-full max-h-screen w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg')} onOpenAutoFocus={e => e.preventDefault()}>
        <Form {...form}>
          <form id="subscription-create-application-form" className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden" onSubmit={form.handleSubmit(onSubmit)}>
            <SheetHeader className="flex flex-shrink-0 flex-col space-y-1 border-b px-6 pe-14 pt-6 pb-4 text-start">
              <SheetTitle className="flex items-center gap-2">
                <Plus className="h-5 w-5" />
                <span>{t('settings.subscriptions.applications.addApplication')}</span>
              </SheetTitle>
              <SheetDescription>{t('settings.subscriptions.applications.addSheetDescription')}</SheetDescription>
            </SheetHeader>

            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-4">
              <ApplicationFieldsGridCreate iconBroken={iconBroken} setIconBroken={setIconBroken} />
              <DownloadLinksSection variant="create" linksFieldName="download_links" rowIdPrefix="create" />
            </div>

            <SheetFooter className="flex-shrink-0 flex-col gap-2 border-t px-6 py-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving} className="w-full sm:w-auto">
                {t('cancel')}
              </Button>
              <Button type="submit" form="subscription-create-application-form" disabled={isSaving} className="w-full sm:w-auto">
                {t('create')}
              </Button>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  )
}

function SubscriptionApplicationSheetEdit({ form, applicationIndex, rowId, open, onOpenChange }: Extract<SubscriptionApplicationSheetProps, { variant: 'edit' }>) {
  const { t } = useTranslation()
  const isRtl = useDirDetection() === 'rtl'
  const [iconBroken, setIconBroken] = useState(false)
  const initialApplicationRef = useRef<SubscriptionApplicationFormData | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const [restoredLinks, setRestoredLinks] = useState<SubscriptionApplicationFormData['download_links'] | null>(null)
  const [restoreLinksVersion, setRestoreLinksVersion] = useState(0)
  const iconUrlWatch = form.watch(`applications.${applicationIndex}.icon_url`)

  useEffect(() => {
    setIconBroken(false)
  }, [iconUrlWatch])

  useEffect(() => {
    if (open) {
      const currentApplication = form.getValues(`applications.${applicationIndex}`) as SubscriptionApplicationFormData | undefined
      initialApplicationRef.current = currentApplication ? cloneApplication(currentApplication) : null
      setCanUndo(Boolean(currentApplication))
    }
  }, [open, form, applicationIndex])

  const undoChanges = () => {
    if (!initialApplicationRef.current) return
    const restoredApplication = cloneApplication(initialApplicationRef.current)
    const setOptions = { shouldDirty: true, shouldTouch: false, shouldValidate: false }

    form.setValue(`applications.${applicationIndex}.name`, restoredApplication.name, setOptions)
    form.setValue(`applications.${applicationIndex}.icon_url`, restoredApplication.icon_url, setOptions)
    form.setValue(`applications.${applicationIndex}.import_url`, restoredApplication.import_url, setOptions)
    form.setValue(`applications.${applicationIndex}.description`, restoredApplication.description, setOptions)
    form.setValue(`applications.${applicationIndex}.recommended`, restoredApplication.recommended, setOptions)
    form.setValue(`applications.${applicationIndex}.show_when_hwid_enabled`, restoredApplication.show_when_hwid_enabled, setOptions)
    form.setValue(`applications.${applicationIndex}.platform`, restoredApplication.platform, setOptions)
    setRestoredLinks(restoredApplication.download_links)
    setRestoreLinksVersion(version => version + 1)
    setIconBroken(false)
    void form.trigger(`applications.${applicationIndex}`)
  }

  const linksFieldName = `applications.${applicationIndex}.download_links` as FieldPath<SubscriptionFormData>

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={isRtl ? 'left' : 'right'} className={cn('flex h-full max-h-screen w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg')} onOpenAutoFocus={e => e.preventDefault()}>
        <SheetHeader className="flex flex-shrink-0 flex-col space-y-1 border-b px-6 pe-14 pt-6 pb-4 text-start">
          <SheetTitle className="flex items-center gap-2">
            <Pencil className="h-5 w-5" />
            <span>{t('settings.subscriptions.applications.editApplication', { defaultValue: 'Edit application' })}</span>
          </SheetTitle>
          <SheetDescription>{t('settings.subscriptions.applications.sheetDescription')}</SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-4">
          <ApplicationFieldsGridEdit form={form} applicationIndex={applicationIndex} iconBroken={iconBroken} setIconBroken={setIconBroken} />
          <DownloadLinksSection
            variant="edit"
            linksFieldName={linksFieldName}
            rowIdPrefix={rowId}
            applicationIndex={applicationIndex}
            restoredLinks={restoredLinks}
            restoreLinksVersion={restoreLinksVersion}
          />
        </div>

        <SheetFooter className="flex-shrink-0 flex-col gap-2 border-t px-6 py-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={undoChanges} disabled={!canUndo}>
            <RotateCcw className="me-2 h-4 w-4" />
            {t('settings.subscriptions.applications.undo', { defaultValue: 'Undo' })}
          </Button>
          <Button type="button" variant="outline" className="w-full sm:w-auto" onClick={() => onOpenChange(false)}>
            {t('close', { defaultValue: 'Close' })}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function AppIconUrlField({ field, iconBroken, setIconBroken }: {
  field: React.ComponentProps<typeof Input>; iconBroken: boolean; setIconBroken: (value: boolean) => void
}) {
  const { t } = useTranslation()
  return (
          <FormItem className="space-y-1">
            <div className="flex items-center gap-1.5">
              <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.iconUrl', { defaultValue: 'Icon URL' })}</FormLabel>
              <IconUrlInfoPopover />
            </div>
            <FormControl>
              <div className="flex items-center gap-2">
                <Input
                  placeholder={t('settings.subscriptions.applications.iconUrlPlaceholder', { defaultValue: 'https://...' })}
                  {...field}
                  className="h-8 min-w-0 flex-1 font-mono text-xs"
                  dir="ltr"
                />
                {field.value && !iconBroken && isValidIconUrl(String(field.value)) ? (
                  <img src={String(field.value)} alt="" className="h-8 w-8 shrink-0 rounded-sm object-cover" onError={() => setIconBroken(true)} />
                ) : (
                  <div className="bg-muted text-muted-foreground/80 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm">
                    <span className="text-[10px]">🖼️</span>
                  </div>
                )}
              </div>
            </FormControl>
            <FormMessage />
          </FormItem>
  )
}

function AppPlatformField({ value, onValueChange }: { value: string | undefined; onValueChange: (value: string) => void }) {
  const { t } = useTranslation()
  return (
          <FormItem className="space-y-1 sm:col-span-2">
            <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.platform')}</FormLabel>
            <Select onValueChange={onValueChange} value={value}>
              <FormControl>
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent className="scrollbar-thin z-[60]">
                {platformOptions.map(option => (
                  <SelectItem key={option.value} value={option.value}>
                    <div className="flex items-center gap-1.5">
                      <PlatformIcon platform={option.value} />
                      <span className="text-xs">{t(option.label)}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
  )
}

function AppDescriptionField({ value, onChange }: { value?: Record<string, string>; onChange: (value: Record<string, string>) => void }) {
  const { t } = useTranslation()
  const isRtl = useDirDetection() === 'rtl'
  const [selectedLanguage, setSelectedLanguage] = useState('en')
  return (
          <FormItem className="space-y-1 sm:col-span-2">
            <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.descriptionApp')}</FormLabel>
            <FormControl>
              <div className="flex flex-col gap-2">
                <Tabs value={selectedLanguage} onValueChange={setSelectedLanguage} className="w-full">
                  <TabsList className="flex h-auto w-full flex-wrap gap-1 overflow-x-auto px-1 sm:w-fit sm:flex-nowrap sm:gap-4">
                    {languageOptions.map(option => (
                      <TabsTrigger key={option.value} className="flex-1 px-1 text-xs sm:flex-none sm:px-2" value={option.value}>
                        <span className="me-1">{option.icon}</span>
                        <span>{option.label}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <Textarea
                  placeholder={t('settings.subscriptions.applications.descriptionPlaceholder', {
                    lang: languageOptions.find(lang => lang.value === selectedLanguage)?.label || 'English',
                  })}
                  value={value?.[selectedLanguage] || ''}
                  onChange={e => onChange({ ...value, [selectedLanguage]: e.target.value })}
                  className={cn('min-h-[60px] resize-none text-xs', isRtl && selectedLanguage !== 'fa' && 'text-left')}
                  dir={isRtl && selectedLanguage !== 'fa' ? 'ltr' : undefined}
                  rows={2}
                />
              </div>
            </FormControl>
            <FormMessage />
          </FormItem>
  )
}

const localApplicationSwitches = [
  { key: 'recommended', label: 'recommended' },
  { key: 'show_when_hwid_enabled', label: 'showWhenHwidEnabled' },
] as const

function AppBooleanField({ value, onValueChange, label }: {
  value?: boolean; onValueChange: (value: boolean) => void; label: string
}) {
  const { t } = useTranslation()
  return (
          <FormItem className="bg-muted/30 flex flex-row items-center justify-between space-y-0 rounded-lg border p-3 sm:col-span-2">
            <div className="space-y-0.5">
              <FormLabel className="text-xs font-medium">{t(`settings.subscriptions.applications.${label}`)}</FormLabel>
              <FormDescription className="text-muted-foreground text-xs">{t(`settings.subscriptions.applications.${label}Description`)}</FormDescription>
            </div>
            <FormControl>
              <Switch checked={value} onCheckedChange={onValueChange} />
            </FormControl>
          </FormItem>
  )
}

function ApplicationFieldsGridCreate({ iconBroken, setIconBroken }: { iconBroken: boolean; setIconBroken: (v: boolean) => void }) {
  const { t } = useTranslation()
  const { control } = useFormContext<SubscriptionApplicationFormData>()
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField
        control={control}
        name="name"
        render={({ field }) => (
          <FormItem className="space-y-1">
            <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.name')}</FormLabel>
            <FormControl>
              <Input placeholder={t('settings.subscriptions.applications.namePlaceholder')} {...field} className="h-8 text-xs" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="icon_url"
        render={({ field }) => <AppIconUrlField field={field} iconBroken={iconBroken} setIconBroken={setIconBroken} />}
      />
      <FormField
        control={control}
        name="platform"
        render={({ field }) => <AppPlatformField value={field.value} onValueChange={field.onChange} />}
      />
      <FormField
        control={control}
        name="import_url"
        render={({ field }) => (
          <FormItem className="space-y-1 sm:col-span-2">
            <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.importUrl')}</FormLabel>
            <FormControl>
              <Input placeholder={t('settings.subscriptions.applications.importUrlPlaceholder')} {...field} className="h-8 font-mono text-xs" dir="ltr" />
            </FormControl>
            <FormDescription className="text-muted-foreground text-xs">{t('settings.subscriptions.applications.importUrlDescription')}</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="description"
        render={({ field }) => <AppDescriptionField value={field.value} onChange={field.onChange} />}
      />
      {localApplicationSwitches.map(({ key, label }) => (
        <FormField key={key} control={control} name={key}
          render={({ field }) => <AppBooleanField value={field.value} onValueChange={field.onChange} label={label} />} />
      ))}
    </div>
  )
}

function ApplicationFieldsGridEdit({
  form,
  applicationIndex,
  iconBroken,
  setIconBroken,
}: {
  form: SubscriptionSettingsForm
  applicationIndex: number
  iconBroken: boolean
  setIconBroken: (v: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField
        control={form.control}
        name={`applications.${applicationIndex}.name`}
        render={({ field }) => (
          <FormItem className="space-y-1">
            <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.name')}</FormLabel>
            <FormControl>
              <Input placeholder={t('settings.subscriptions.applications.namePlaceholder')} {...field} className="h-8 text-xs" />
            </FormControl>
            {form.formState.errors.applications?.[applicationIndex]?.name && (
              <p className="text-destructive text-[0.8rem] font-medium">{t('validation.required', { field: t('settings.subscriptions.applications.name') })}</p>
            )}
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`applications.${applicationIndex}.icon_url`}
        render={({ field }) => <AppIconUrlField field={field} iconBroken={iconBroken} setIconBroken={setIconBroken} />}
      />
      <FormField
        control={form.control}
        name={`applications.${applicationIndex}.platform`}
        render={({ field }) => <AppPlatformField value={field.value} onValueChange={field.onChange} />}
      />
      <FormField
        control={form.control}
        name={`applications.${applicationIndex}.import_url`}
        render={({ field }) => (
          <FormItem className="space-y-1 sm:col-span-2">
            <FormLabel className="text-muted-foreground/80 text-xs">{t('settings.subscriptions.applications.importUrl')}</FormLabel>
            <FormControl>
              <Input placeholder={t('settings.subscriptions.applications.importUrlPlaceholder')} {...field} className="h-8 text-left font-mono text-xs" dir="ltr" />
            </FormControl>
            <FormDescription className="text-muted-foreground text-xs">{t('settings.subscriptions.applications.importUrlDescription')}</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`applications.${applicationIndex}.description`}
        render={({ field }) => <AppDescriptionField value={field.value} onChange={field.onChange} />}
      />
      {localApplicationSwitches.map(({ key, label }) => (
        <FormField key={key} control={form.control} name={`applications.${applicationIndex}.${key}`}
          render={({ field }) => <AppBooleanField value={field.value} onValueChange={field.onChange} label={label} />} />
      ))}
    </div>
  )
}

type DownloadLinksSectionProps = {
  variant: 'create' | 'edit'
  linksFieldName: string
  rowIdPrefix: string
  applicationIndex?: number
  restoredLinks?: SubscriptionApplicationFormData['download_links'] | null
  restoreLinksVersion?: number
}

type LinkForm = SubscriptionFormData & SubscriptionApplicationFormData
type LinkErrors = FieldErrors<SubscriptionApplicationFormData>['download_links']
type LinkInputBinding = React.ComponentProps<typeof Input>

function useRestoreDownloadLinks(props: DownloadLinksSectionProps, replace: (links: SubscriptionApplicationFormData['download_links']) => void) {
  const { variant, restoredLinks, restoreLinksVersion = 0 } = props
  useEffect(() => {
    if (variant !== 'edit' || restoreLinksVersion === 0 || !restoredLinks) return
    replace(restoredLinks.map(link => ({ ...link })))
  }, [replace, restoredLinks, restoreLinksVersion, variant])
}

function linkErrorsForVariant(errors: FieldErrors<LinkForm>, props: DownloadLinksSectionProps): LinkErrors {
  if (props.variant === 'create') return (errors as FieldErrors<SubscriptionApplicationFormData>).download_links
  if (props.applicationIndex === undefined) return
  return (errors as FieldErrors<SubscriptionFormData>).applications?.[props.applicationIndex]?.download_links
}

function LinkNameInput({ field, invalid, ltrForThis }: { field: LinkInputBinding; invalid: boolean; ltrForThis: boolean }) {
  const { t } = useTranslation()
  return (
                    <FormItem className="min-w-0 flex-1">
                      <FormControl>
                        <Input
                          placeholder={t('settings.subscriptions.applications.downloadLinkNamePlaceholder')}
                          name={field.name}
                          onBlur={field.onBlur}
                          onChange={field.onChange}
                          ref={field.ref}
                          value={String(field.value ?? '')}
                          className={cn('h-7 text-xs', ltrForThis && 'text-left')}
                          dir={ltrForThis ? 'ltr' : undefined}
                        />
                      </FormControl>
                      {invalid && (
                        <p className="text-destructive text-[0.75rem] font-medium">
                          {t('validation.required', { field: t('settings.subscriptions.applications.downloadLinkName', { defaultValue: 'Download link name' }) })}
                        </p>
                      )}
                    </FormItem>
  )
}

function LinkUrlInput({ field, invalid }: { field: LinkInputBinding; invalid: boolean }) {
  const { t } = useTranslation()
  return (
                    <FormItem className="min-w-0 flex-1">
                      <FormControl>
                        <Input
                          placeholder={t('settings.subscriptions.applications.downloadLinkUrlPlaceholder')}
                          name={field.name}
                          onBlur={field.onBlur}
                          onChange={field.onChange}
                          ref={field.ref}
                          value={String(field.value ?? '')}
                          className="h-7 text-left font-mono text-xs"
                          dir="ltr"
                        />
                      </FormControl>
                      {invalid && <p className="text-destructive text-[0.75rem] font-medium">{t('validation.url', { defaultValue: 'Please enter a valid URL' })}</p>}
                    </FormItem>
  )
}

function LinkLanguageField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
                      <FormItem className="w-full sm:w-24">
                        <Select onValueChange={onChange} value={value}>
                          <FormControl>
                            <SelectTrigger className="h-7 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent className="scrollbar-thin z-[60]">
                            {languageOptions.map(option => (
                              <SelectItem key={option.value} value={option.value}>
                                <div className="flex items-center gap-1.5">
                                  <span className="text-xs">{option.icon}</span>
                                  <span className="text-xs">{option.label}</span>
                                </div>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
  )
}

function DownloadLinkRow({ control, base, ltrForThis, nameError, urlError, canRemove, onRemove }: {
  control: Control<LinkForm>; base: string; ltrForThis: boolean; nameError: boolean; urlError: boolean;
  canRemove: boolean; onRemove: () => void;
}) {
  const { t } = useTranslation()
  return <div className="bg-muted/20 flex flex-col gap-2 rounded-md border p-2 sm:flex-row">
    <FormField control={control} name={`${base}.name` as FieldPath<LinkForm>}
      render={({ field }) => <LinkNameInput field={{ ...field, value: String(field.value ?? '') }} invalid={nameError} ltrForThis={ltrForThis} />} />
    <FormField control={control} name={`${base}.url` as FieldPath<LinkForm>}
      render={({ field }) => <LinkUrlInput field={{ ...field, value: String(field.value ?? '') }} invalid={urlError} />} />
    <div className="flex items-start gap-2 sm:items-center">
      <FormField control={control} name={`${base}.language` as FieldPath<LinkForm>}
        render={({ field }) => <LinkLanguageField value={String(field.value ?? 'en')} onChange={field.onChange} />} />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={onRemove}
                    disabled={!canRemove}
                    className="text-destructive hover:bg-destructive/10 h-7 w-7 shrink-0 p-0 disabled:opacity-40"
                    aria-label={t('remove', { defaultValue: 'Remove' })}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
    </div>
  </div>
}

function useDownloadLinks(props: DownloadLinksSectionProps) {
  const { linksFieldName } = props
  const { control } = useFormContext<LinkForm>()
  const { errors } = useFormState({ control })
  const { fields, append, remove, replace } = useFieldArray({
    control, name: linksFieldName as FieldArrayPath<LinkForm>,
  })
  useRestoreDownloadLinks(props, replace)
  const watchedLinks = useWatch({
    control, name: linksFieldName as FieldPath<LinkForm>,
  }) as { language?: string }[] | undefined
  return { control, fields, remove, watchedLinks, linkErrors: linkErrorsForVariant(errors, props),
    addDownloadLink: () => append({ name: '', url: '', language: 'en' }) }
}

function DownloadLinksSection(props: DownloadLinksSectionProps) {
  const { linksFieldName, rowIdPrefix } = props
  const { t } = useTranslation()
  const isRtl = useDirDetection() === 'rtl'
  const { control, fields, remove, watchedLinks, linkErrors, addDownloadLink } = useDownloadLinks(props)
  const downloadLinksRootError = linkErrors?.message
  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <FormLabel className="text-muted-foreground/80 text-xs font-medium">
          {t('settings.subscriptions.applications.downloadLinks')} ({fields.length})
        </FormLabel>
        <Button type="button" variant="outline" size="sm" onClick={addDownloadLink} className="h-7 w-full text-xs sm:w-auto">
          <Plus className="me-1 h-3 w-3" />
          <span className="hidden sm:inline">{t('settings.subscriptions.applications.addDownloadLink')}</span>
          <span className="sm:hidden">{t('settings.subscriptions.applications.addDownloadLink', { defaultValue: 'Add Link' })}</span>
        </Button>
      </div>

      {downloadLinksRootError && (
        <p className="text-destructive px-1 text-[0.8rem] font-medium">{t('settings.subscriptions.applications.downloadLinksRequired', { defaultValue: 'At least one download link is required' })}</p>
      )}

      {fields.length === 0 ? (
        <div className="text-muted-foreground py-4 text-center">
          <p className="text-xs">{t('settings.subscriptions.applications.noDownloadLinks')}</p>
        </div>
      ) : (
        <div className="max-h-[min(50dvh,28rem)] space-y-2 overflow-y-auto pe-0.5">
          {fields.map((linkField, linkIndex) => <DownloadLinkRow
            key={`${rowIdPrefix}-${linkField.id}`} base={`${linksFieldName}.${linkIndex}`}
            control={control} ltrForThis={isRtl && (watchedLinks?.[linkIndex]?.language ?? 'en') !== 'fa'}
            nameError={!!linkErrors?.[linkIndex]?.name} urlError={!!linkErrors?.[linkIndex]?.url}
            canRemove={fields.length > 1} onRemove={() => remove(linkIndex)} />)}
        </div>
      )}
    </div>
  )
}
