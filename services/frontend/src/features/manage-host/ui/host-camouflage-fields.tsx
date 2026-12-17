import { XrayStreamFinalmaskFields } from '@/entities/core-config'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Alert, AlertDescription } from '@/shared/ui/alert'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Plus, Info, AlertTriangle, ChevronsLeftRightEllipsis } from 'lucide-react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type { HostEditorForm } from '../model/host-modal-model'
import { NoiseItem } from './noise-item'

function hasDeprecatedCamouflage(form: HostEditorForm) {
  const selectedNoiseSettings = form.watch('noise_settings.xray')
  const selectedFragmentSettings = form.watch('fragment_settings.xray')
  const hasFragmentPopulated = Boolean(
    String(selectedFragmentSettings?.packets ?? '').trim() || String(selectedFragmentSettings?.length ?? '').trim() || String(selectedFragmentSettings?.interval ?? '').trim(),
  )
  const hasNoisePopulated = (selectedNoiseSettings || []).some(noise => noise && (String(noise.packet ?? '').trim() || String(noise.delay ?? '').trim()))
  return hasFragmentPopulated || hasNoisePopulated
}

function LegacyCamouflageNotice({ form }: { form: HostEditorForm }) {
  const { t } = useTranslation()
  if (!hasDeprecatedCamouflage(form)) return null
  return (
    <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-100">
      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
      <AlertDescription className="text-xs sm:text-sm">
        {t('hostsDialog.fragmentNoiseDeprecated', {
          defaultValue: '`noise` and `fragment` are being removed in newer versions — use `finalMask` instead.',
        })}
      </AlertDescription>
    </Alert>
  )
}

function XrayFragmentFields({ form }: { form: HostEditorForm }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="flex items-center gap-2 text-sm font-medium">
          {t('hostsDialog.fragment.title')}
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
                <Info className="text-muted-foreground h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.fragment.info')}</p>
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.fragment.info.attention')}</p>
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.fragment.info.examples')}</p>
                <p className="text-muted-foreground overflow-hidden text-[11px]">100-200,10-20,tlshello 100-200,10-20,1-3</p>
              </div>
            </PopoverContent>
          </Popover>
        </h4>
      </div>
      <div className="grid grid-cols-3 gap-4">
        <FormField
          control={form.control}
          name="fragment_settings.xray.packets"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.fragment.packets')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.fragment.packetsPlaceholder')} {...field} value={field.value || ''} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="fragment_settings.xray.length"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.fragment.length')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.fragment.lengthPlaceholder')} {...field} value={field.value || ''} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="fragment_settings.xray.interval"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.fragment.interval')}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.fragment.intervalPlaceholder')} {...field} value={field.value || ''} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </div>
  )
}

const noiseField = 'noise_settings.xray'
const markEdited = { shouldDirty: true, shouldTouch: true }

function appendNoise(form: HostEditorForm) {
  const current = form.getValues(noiseField) || []
  form.setValue(noiseField, [...current, { type: 'rand', packet: '', delay: '', apply_to: 'ip' }], markEdited)
}

function removeNoise(form: HostEditorForm, index: number) {
  const current = form.getValues(noiseField) || []
  form.setValue(noiseField, current.filter((_, position) => position !== index), markEdited)
}

function duplicateNoise(form: HostEditorForm, index: number) {
  const current = form.getValues(noiseField) || []
  const item = current[index]
  if (!item) return
  form.setValue(noiseField, [...current.slice(0, index + 1), { ...item }, ...current.slice(index + 1)], markEdited)
}

function XrayNoiseFields({ form }: { form: HostEditorForm }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'
  const selectedNoiseSettings = form.watch(noiseField)
  const addNoiseSetting = useCallback(() => appendNoise(form), [form])
  const removeNoiseSetting = useCallback((index: number) => removeNoise(form, index), [form])
  const duplicateNoiseSetting = useCallback((index: number) => duplicateNoise(form, index), [form])

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h4 className="text-sm font-medium">{t('hostsDialog.noise.title')}</h4>
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
                <Info className="text-muted-foreground h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.noise.info')}</p>
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.noise.info.attention')}</p>
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.noise.info.examples')}</p>
                <p className="text-muted-foreground overflow-hidden text-[11px]">
                  rand:10-20,10-20 rand:10-20,10-20 &base64:7nQBAAABAAAAAAAABnQtcmluZwZtc2VkZ2UDbmV0AAABAAE=,10-25
                </p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <Button type="button" variant="outline" size="icon" className="h-6 w-6" onClick={addNoiseSetting} title={t('hostsDialog.noise.addNoise')}>
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      <div className="space-y-2">
        {(selectedNoiseSettings || []).map((_, index) => (
          <NoiseItem key={index} index={index} form={form} onRemove={removeNoiseSetting} onDuplicate={duplicateNoiseSetting} t={t} />
        ))}
        {(selectedNoiseSettings || []).length === 0 && <div className="text-muted-foreground py-8 text-center text-sm">{t('hostsDialog.noise.noNoiseSettings')}</div>}
      </div>
    </div>
  )
}

function XrayFinalMaskFields({ form }: { form: HostEditorForm }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const infoPopoverSide = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const infoPopoverAlign = isMobile ? 'center' : 'start'

  return (
    <div className="space-y-4 pt-4 border-t">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h4 className="text-sm font-medium">{t('hostsDialog.finalmask.title', { defaultValue: 'FinalMask Settings' })}</h4>
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
                <Info className="text-muted-foreground h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={infoPopoverSide} align={infoPopoverAlign} sideOffset={5}>
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.finalmask.info', { defaultValue: 'Configure custom finalmask client configurations (TCP, UDP, and QUIC params).' })}</p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <Switch
          checked={form.watch('final_mask_settings') !== undefined && form.watch('final_mask_settings') !== null}
          onCheckedChange={(checked) => {
            if (checked) {
              form.setValue('final_mask_settings', {
                tcp: [],
                udp: [],
                quicParams: {}
              }, { shouldDirty: true, shouldTouch: true })
            } else {
              form.setValue('final_mask_settings', undefined, { shouldDirty: true, shouldTouch: true })
            }
          }}
        />
      </div>
      {form.watch('final_mask_settings') !== undefined && form.watch('final_mask_settings') !== null && (
        <XrayStreamFinalmaskFields
          value={form.watch('final_mask_settings')}
          onChange={next => form.setValue('final_mask_settings', next, { shouldDirty: true, shouldTouch: true })}
          t={t}
        />
      )}
    </div>
  )
}

function SingBoxFragmentTab({ form }: { form: HostEditorForm }) {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
    <TabsContent dir={dir} value="singbox">
      <div className="space-y-6">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="flex items-center gap-2 text-sm font-medium">{t('hostsDialog.fragment.title')}</h4>
          </div>
          <div className="grid grid-cols-1 gap-4">
            <FormField
              control={form.control}
              name="fragment_settings.sing_box.fragment"
              render={({ field }) => (
                <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
                  <div className="space-y-0.5">
                    <FormLabel className="text-base">{t('hostsDialog.fragment.fragment')}</FormLabel>
                  </div>
                  <FormControl>
                    <div onClick={e => e.stopPropagation()}>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </div>
                  </FormControl>
                </FormItem>
              )}
            />
            {form.watch('fragment_settings.sing_box.fragment') && (
              <>
                <FormField
                  control={form.control}
                  name="fragment_settings.sing_box.fragment_fallback_delay"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('hostsDialog.fragment.fallbackDelay')}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="e.g. 100"
                          {...field}
                          value={field.value ? field.value.replace('ms', '') : ''}
                          onChange={e => {
                            const value = e.target.value
                            field.onChange(value)
                          }}
                          title="Enter a number (e.g., 100)"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="fragment_settings.sing_box.record_fragment"
                  render={({ field }) => (
                    <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
                      <div className="space-y-0.5">
                        <FormLabel className="text-base">{t('hostsDialog.fragment.recordFragment')}</FormLabel>
                      </div>
                      <FormControl>
                        <div onClick={e => e.stopPropagation()}>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </div>
                      </FormControl>
                    </FormItem>
                  )}
                />
              </>
            )}
          </div>
        </div>
      </div>
    </TabsContent>
  )
}

function XrayCamouflageTab({ form }: { form: HostEditorForm }) {
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="xray">
      <div className="space-y-6">
        <LegacyCamouflageNotice form={form} />
        <XrayFragmentFields form={form} />
        <XrayNoiseFields form={form} />
        <XrayFinalMaskFields form={form} />
      </div>
    </TabsContent>
  )
}

export function HostCamouflageFields({ form }: { form: HostEditorForm }) {
  const dir = useDirDetection()
  const { t } = useTranslation()
  return (
  <AccordionItem className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="camouflag">
    <AccordionTrigger>
      <div className="flex items-center gap-2">
        <ChevronsLeftRightEllipsis className="h-4 w-4" />
        <span>{t('hostsDialog.camouflagSettings')}</span>
      </div>
    </AccordionTrigger>
    <AccordionContent className="px-2">
      <Tabs dir={dir} defaultValue="xray" className="w-full">
        <TabsList className="mb-4 grid w-full grid-cols-2">
          <TabsTrigger value="xray">Xray</TabsTrigger>
          <TabsTrigger value="singbox">SingBox</TabsTrigger>
        </TabsList>
        <XrayCamouflageTab form={form} />
        <SingBoxFragmentTab form={form} />
      </Tabs>
    </AccordionContent>
  </AccordionItem>
  )
}
