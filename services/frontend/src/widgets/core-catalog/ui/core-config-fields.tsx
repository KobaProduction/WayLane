import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { type CoreBackendType } from '@/entities/core-config'
import { useTranslation } from 'react-i18next'
import { type CoreForm } from '../model/core-modal-model'
import { type CoreDocument } from '../model/use-core-document'
import { type CoreKeyTools } from '../model/use-core-key-tools'

export function CoreJsonPane({ form, document, isDialogOpen, setIsCodeEditorFullscreen }: { form: CoreForm; document: CoreDocument; isDialogOpen: boolean; setIsCodeEditorFullscreen: (full: boolean) => void }) {
  const { validation, handleAceEditorChange, handleEditorValidation } = document
  return (
    <div className="flex flex-col">
      <div className="flex flex-col space-y-4 md:h-full">
        {/* Form: Core configuration JSON */}
        <FormField
          control={form.control}
          name="config"
          render={({ field }) => (
            <FormItem className="md:flex md:h-full md:flex-col">
              <FormControl className="md:flex md:flex-1">
                <CodeEditorPanel
                  value={field.value || ''}
                  language="json"
                  onChange={value => handleAceEditorChange(value, field.onChange)}
                  onValidate={handleEditorValidation}
                  enableFullscreen
                  dialogOpen={isDialogOpen}
                  onFullscreenChange={setIsCodeEditorFullscreen}
                  embeddedContainerClassName="h-[calc(50vh-1rem)] sm:h-[calc(55vh-1rem)] md:h-[600px]"
                />
              </FormControl>
              {validation.error && !validation.isValid && <FormMessage>{validation.error}</FormMessage>}
            </FormItem>
          )}
        />
      </div>
    </div>
  )
}

function CoreNameField({ form }: { form: CoreForm }) {
  const { t } = useTranslation()
  return (
    <FormField
      control={form.control}
      name="name"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('coreConfigModal.name')}</FormLabel>
          <FormControl>
            <Input
              isError={!!form.formState.errors.name}
              placeholder={form.formState.errors.name ? t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' }) : t('coreConfigModal.namePlaceholder')}
              {...field}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function BackendPicker({ value, onChange }: { value?: CoreBackendType; onChange: (value: string) => void }) {
  const { t } = useTranslation()
  return (
  <Select
    value={value ?? 'xray'}
    onValueChange={onChange}
  >
    <SelectTrigger>
      <SelectValue placeholder={t('coreConfigModal.backendType', { defaultValue: 'Type' })} />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="xray">Xray</SelectItem>
      <SelectItem value="wg">WireGuard / AmneziaWG 3.1</SelectItem>
    </SelectContent>
  </Select>
  )
}

function CoreBackendField({ form, applyBackendTemplate }: { form: CoreForm; applyBackendTemplate: (type: CoreBackendType) => void }) {
  const { t } = useTranslation()
  function changeBackend(value: string, change: (type: CoreBackendType) => void) {
    const next = value as CoreBackendType
    change(next)
    form.setValue('fallback_id', [], { shouldDirty: true })
    form.setValue('excluded_inbound_ids', [], { shouldDirty: true })
    applyBackendTemplate(next)
  }
  return (
<FormField
  control={form.control}
  name="type"
  render={({ field }) => (
    <FormItem>
      <FormLabel>{t('coreConfigModal.backendType', { defaultValue: 'Type' })}</FormLabel>
      <FormControl>
        <BackendPicker value={field.value} onChange={value => changeBackend(value, field.onChange)} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )}
/>
  )
}

export function CoreIdentityFields({ form, applyBackendTemplate }: { form: CoreForm; applyBackendTemplate: (type: CoreBackendType) => void }) {
  return <>
    <CoreNameField form={form} />
    <CoreBackendField form={form} applyBackendTemplate={applyBackendTemplate} />
  </>
}

export function CoreWireGuardOptions({ isXrayBackend, applyAmneziaWGTemplate, applyPlainWireGuardTemplate, tools }: { isXrayBackend: boolean; applyAmneziaWGTemplate: () => void; applyPlainWireGuardTemplate: () => void; tools: CoreKeyTools }) {
  const { t } = useTranslation()
  const { viewWireGuardKeys, generatedWireGuardKeyPair } = tools
  return (
    <div>
      {!isXrayBackend && (
        <div className="mb-3 space-y-2">
          <Button type="button" variant="outline" onClick={applyAmneziaWGTemplate} className="w-full">
            AmneziaWG 3.1 — применить профиль
          </Button>
          <Button type="button" variant="outline" onClick={applyPlainWireGuardTemplate} className="w-full">
            WireGuard — режим совместимости (без маскировки)
          </Button>
          <p className="text-muted-foreground text-xs">
            AmneziaWG используется по умолчанию для новых ядер. Обычный WireGuard работает только без маскировки.
            Новая автономная Node пока не умеет разворачивать эти ядра; сохранение настроек не означает запуск VPN.
          </p>
        </div>
      )}
      {!isXrayBackend && (
        <LoaderButton type="button" onClick={viewWireGuardKeys} className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11" isLoading={false}>
          <span className="flex items-center gap-2 truncate">
            {generatedWireGuardKeyPair && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-green-500 ring-2 ring-green-500/20" />}
            {t('coreConfigModal.generateWireGuardKeyPair', { defaultValue: 'Generate WireGuard keypair' })}
          </span>
        </LoaderButton>
      )}
    </div>
  )
}
