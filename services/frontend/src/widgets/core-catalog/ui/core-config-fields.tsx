import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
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

export function CoreIdentityFields({ form }: { form: CoreForm }) {
  const { t } = useTranslation()
  const engine = form.watch('type')
  return <>
    <CoreNameField form={form} />
    <div className="space-y-1">
      <span className="text-sm font-medium">{t('coreConfigModal.backendType')}</span>
      <p>{engine === 'wg' ? 'WireGuard / AmneziaWG' : 'Xray'}</p>
    </div>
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
