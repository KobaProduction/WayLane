import { Checkbox } from '@/shared/ui/checkbox'
import { FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Label } from '@/shared/ui/label'
import { OPTIONAL_API_SERVICES, REQUIRED_API_SERVICES, XrayInboundTagPicker } from '@/entities/core-config'
import { useTranslation } from 'react-i18next'
import { type CoreForm } from '../model/core-modal-model'
import { type CoreDocument } from '../model/use-core-document'
import { apiServicesUnknownMessage } from '../model/core-config-submit'

function CoreXrayInboundFields({ form, inboundTags }: { form: CoreForm; inboundTags: string[] }) {
  const { t } = useTranslation()
  return (
    <>
    <FormField
      control={form.control}
      name="fallback_id"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('coreConfigModal.fallback')}</FormLabel>
          <XrayInboundTagPicker
            inboundTags={inboundTags}
            value={field.value ?? []}
            onChange={field.onChange}
            emptyHint={t('coreConfigModal.selectFallback')}
            placeholder={t('coreConfigModal.selectFallback')}
            clearAllLabel={t('coreConfigModal.clearAllFallbacks')}
          />
          <FormMessage />
        </FormItem>
      )}
    />

    <FormField
      control={form.control}
      name="excluded_inbound_ids"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('coreConfigModal.excludedInbound')}</FormLabel>
          <XrayInboundTagPicker
            inboundTags={inboundTags}
            value={field.value ?? []}
            onChange={field.onChange}
            emptyHint={t('coreConfigModal.selectInbound')}
            placeholder={t('coreConfigModal.selectInbound')}
            clearAllLabel={t('coreConfigModal.clearAllExcluded')}
          />
          <FormMessage />
        </FormItem>
      )}
    />
    </>
  )
}

function CoreXrayServices({ document }: { document: CoreDocument }) {
  const { t } = useTranslation()
  const { selectedApiServices, unknownApiServices, validation, handleToggleApiService } = document
  return (
    <div className="space-y-2">
      <Label className="block">{t('coreConfigModal.apiServices', { defaultValue: 'API Services' })}</Label>
      <div className="space-y-2 rounded-md border p-3">
        {REQUIRED_API_SERVICES.map(svc => (
          <label key={svc} className="flex items-center gap-2 opacity-60">
            <Checkbox checked disabled />
            <span className="text-sm">{svc}</span>
            <span className="text-muted-foreground text-xs">
              {t('coreConfigModal.apiServiceAlwaysOn', { defaultValue: 'always on' })}
            </span>
          </label>
        ))}
        {OPTIONAL_API_SERVICES.map(svc => (
          <label key={svc} className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={selectedApiServices.includes(svc)}
              onCheckedChange={checked => handleToggleApiService(svc, checked === true)}
              disabled={!validation.isValid}
            />
            <span className="text-sm">{svc}</span>
          </label>
        ))}
        {unknownApiServices.length > 0 && (
          <p className="text-destructive text-xs">{apiServicesUnknownMessage(unknownApiServices, t)}</p>
        )}
      </div>
    </div>
  )
}

export function CoreXrayOptions({ form, document }: { form: CoreForm; document: CoreDocument }) {
  return <>
    <CoreXrayInboundFields form={form} inboundTags={document.inboundTags} />
    <CoreXrayServices document={document} />
  </>
}
